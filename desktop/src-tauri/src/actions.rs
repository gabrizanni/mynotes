//! App actions requested from outside the webview: a second launch (`--action record-dialog`,
//! which is how Hyprland and other Wayland key binds reach the app), the tray, or the global
//! shortcut. Each one shows the main window and emits `app://action {action}` to it.
//!
//! Window routing: closing the main window destroys it, but the app may live on, because the
//! recording capsule is another window. So [`show_main`] recreates the main window from the
//! app configuration when it is gone, and [`main_window_destroyed`] quits the app when no tray
//! is there to reopen it: no state leaves a running app that nothing can show or quit. On a Mac
//! the Dock is always there: closing the window only hides it ([`stay_in_dock`]).

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime};

use serde_json::json;
use tauri::{AppHandle, Emitter, Manager, PhysicalSize, Runtime, WebviewWindow, WebviewWindowBuilder, Window};
#[cfg(target_os = "macos")]
use tauri::{RunEvent, WindowEvent};
use tauri_plugin_log::log;

use crate::events::ACTION_EVENT;

pub const MAIN_LABEL: &str = "main";

/// Set once the app is exiting, so a second exit request is not sent.
static EXITING: AtomicBool = AtomicBool::new(false);

/// What closing the main window leads to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AfterMainClosed {
    /// The tray, or the Dock of a Mac, can reopen the window or quit; recording state and notifications go on.
    KeepRunning,
    /// Nothing could bring the window back or quit the app (the capsule only stops a recording).
    Quit,
}

/// Whether the app can be opened again and quit without its main window.
pub fn within_reach<R: Runtime>(app: &AppHandle<R>) -> bool {
    cfg!(target_os = "macos") || app.tray_by_id(crate::tray::TRAY_ID).is_some()
}

pub fn after_main_closed(within_reach: bool) -> AfterMainClosed {
    if within_reach {
        AfterMainClosed::KeepRunning
    } else {
        AfterMainClosed::Quit
    }
}

/// The shell ends an app with its last window, unless told not to. `code` is there when somebody asked to quit.
pub fn outlives_its_windows(code: Option<i32>, within_reach: bool) -> bool {
    code.is_none() && after_main_closed(within_reach) == AfterMainClosed::KeepRunning
}

/// Exit once; the tray's "Quit MyNotes" and a closed main window without a tray both end here.
pub fn quit<R: Runtime>(app: &AppHandle<R>) {
    if !EXITING.swap(true, Ordering::SeqCst) {
        log::info!("[Actions] Quitting");
        app.exit(0);
    }
}

/// Called when the main window is destroyed.
pub fn main_window_destroyed<R: Runtime>(app: &AppHandle<R>) {
    // TODO: [TECH-DEBT] the webview opens a queue session (`session.open`) and nothing sends
    // `session.close` when its window goes away (docs/SERVE.md asks for it, except with
    // background transcription); the lease keeps renewing until the app quits.
    match after_main_closed(within_reach(app)) {
        AfterMainClosed::KeepRunning => log::info!("[Actions] Main window closed"),
        AfterMainClosed::Quit => quit(app),
    }
}

/// As the other apps of a Mac do: the window that is closed goes away with its page as it is, and a click in the Dock
/// brings it back. ⌘Q, Quit and the end of the session close no window: nothing here holds them.
#[cfg(target_os = "macos")]
pub fn stay_in_dock<R: Runtime>(app: &AppHandle<R>, event: &RunEvent) {
    match event {
        RunEvent::WindowEvent { label, event: WindowEvent::CloseRequested { api, .. }, .. } if label == MAIN_LABEL => {
            let Some(window) = app.get_webview_window(MAIN_LABEL) else { return };
            // Full screen has a space of its own, which hiding leaves behind, black: that window closes, and is made again.
            if !window.is_fullscreen().unwrap_or(false) && window.hide().is_ok() {
                log::info!("[Actions] Main window hidden");
                api.prevent_close();
            }
        }
        // Also when the system sees a window: it may be the recording capsule.
        RunEvent::Reopen { .. } => show_main(app),
        _ => {}
    }
}

/// Actions a launch argument may request.
pub const ACTIONS: &[&str] = &["record-dialog", "show"];

/// The record shortcut. Only these keys may also stop a recording (`app/useRecordRequest.ts`).
pub const RECORD_SHORTCUT_ACTION: &str = "record-shortcut";

/// How long an action waits for a window that can hear it. The first setup and an update of the
/// engine keep the pages closed for minutes: by then nobody wants that recording any more.
const PENDING_FOR: Duration = Duration::from_secs(30);

/// An action asked for while no window could hear it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingAction {
    action: String,
    asked: SystemTime,
}

impl PendingAction {
    pub fn new(action: String) -> Self {
        Self { action, asked: SystemTime::now() }
    }

    /// The action, unless too much time went by.
    pub fn still_wanted(self, now: SystemTime) -> Option<String> {
        now.duration_since(self.asked).is_ok_and(|waited| waited <= PENDING_FOR).then_some(self.action)
    }
}

/// The allowlisted value of `--action NAME` or `--action=NAME`, if any.
pub fn parse_action<S: AsRef<str>>(args: &[S]) -> Option<String> {
    let mut iter = args.iter().map(AsRef::as_ref);
    while let Some(arg) = iter.next() {
        let value = match arg.strip_prefix("--action=") {
            Some(value) => Some(value),
            None if arg == "--action" => iter.next(),
            None => None,
        };
        if let Some(value) = value {
            return ACTIONS.contains(&value).then(|| value.to_owned());
        }
    }
    None
}

/// Show the main window, creating it again from the app configuration if it was closed.
pub fn show_main<R: Runtime>(app: &AppHandle<R>) {
    show_main_window(app);
}

/// [`show_main`]; `Some(true)` when the window had to be created, `None` when that failed.
fn show_main_window<R: Runtime>(app: &AppHandle<R>) -> Option<bool> {
    let (window, created) = match app.get_webview_window(MAIN_LABEL) {
        Some(window) => (window, false),
        None => match create_main(app) {
            Ok(window) => (window, true),
            Err(error) => {
                log::error!("[Actions] Main window not recreated — {{ error: {error} }}");
                return None;
            }
        },
    };
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    Some(created)
}

fn create_main<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<WebviewWindow<R>> {
    let config = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == MAIN_LABEL)
        .cloned()
        .ok_or(tauri::Error::WindowNotFound)?;
    log::info!("[Actions] Recreating the main window");
    WebviewWindowBuilder::from_config(app, &config)?.build()
}

/// What the inside of a window may measure on a screen with this much room, `frame` being its title bar and borders.
fn inside(size: PhysicalSize<u32>, frame: PhysicalSize<u32>, room: PhysicalSize<u32>) -> PhysicalSize<u32> {
    PhysicalSize::new(
        size.width.min(room.width.saturating_sub(frame.width)),
        size.height.min(room.height.saturating_sub(frame.height)),
    )
}

/// Bring a main window that is larger than its screen back inside it: its size may come from a display that is gone.
pub fn fit_screen<R: Runtime>(window: &Window<R>) {
    let (Ok(size), Ok(outer), Ok(Some(screen))) = (window.inner_size(), window.outer_size(), window.current_monitor())
    else {
        return;
    };
    let frame = PhysicalSize::new(outer.width.saturating_sub(size.width), outer.height.saturating_sub(size.height));
    let fitting = inside(size, frame, screen.work_area().size);
    if window.label() == MAIN_LABEL && fitting != size {
        let _ = window.set_size(fitting);
        let _ = window.center();
    }
}

/// Bring the window forward and tell the webview what was asked.
pub fn dispatch<R: Runtime>(app: &AppHandle<R>, action: &str) {
    log::info!("[Actions] Dispatching — {{ action: {action} }}");
    let created = show_main_window(app);
    if action == "show" {
        return;
    }
    if created == Some(true) {
        // A new webview is not listening yet: it reads the action with `take_pending_action`.
        if let Some(state) = app.try_state::<crate::commands::AppState>() {
            *state.pending_action.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) =
                Some(PendingAction::new(action.to_owned()));
        }
        return;
    }
    if let Err(error) = app.emit_to(MAIN_LABEL, ACTION_EVENT, json!({ "action": action })) {
        log::warn!("[Actions] Action not delivered — {{ action: {action}, error: {error} }}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::utils::config::WindowConfig;

    /// The app's own main window, as `tauri.conf.json` declares it.
    fn main_window_config() -> WindowConfig {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let main = config["app"]["windows"].as_array().unwrap().iter().find(|w| w["label"] == MAIN_LABEL).unwrap();
        serde_json::from_value(main.clone()).unwrap()
    }

    fn mock_app() -> tauri::App<tauri::test::MockRuntime> {
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().app.windows = vec![main_window_config()];
        tauri::test::mock_builder().build(context).unwrap()
    }

    /// The state the bug left behind: the main window was closed (destroyed) while the recording
    /// capsule exists, so the app keeps running with no main window. (The mock runtime only
    /// forgets a destroyed window inside `run`, so the test starts from that state directly.)
    #[test]
    fn reopening_brings_back_the_main_window_when_only_the_capsule_is_left() {
        let app = mock_app();
        let handle = app.handle();
        let capsule = WebviewWindowBuilder::new(handle, crate::commands::CAPSULE_LABEL, tauri::WebviewUrl::default())
            .build()
            .unwrap();
        assert!(handle.get_webview_window(MAIN_LABEL).is_none());
        show_main(handle); // Tray "Open MyNotes", a second launch, or any action.
        assert!(handle.get_webview_window(MAIN_LABEL).is_some(), "show_main built the configured main window");
        show_main(handle); // Already there: shown, not duplicated.
        assert_eq!(handle.webview_windows().len(), 2);
        capsule.destroy().unwrap();
    }

    #[test]
    fn an_action_for_a_recreated_window_waits_for_its_webview() {
        let app = mock_app();
        let handle = app.handle();
        handle.manage(crate::commands::AppState::for_tests());
        dispatch(handle, "record-dialog");
        let state = handle.state::<crate::commands::AppState>();
        let pending = state.pending_action.lock().unwrap().take().expect("read by take_pending_action");
        assert_eq!(pending.still_wanted(SystemTime::now()).as_deref(), Some("record-dialog"));
    }

    #[test]
    fn an_action_that_waited_for_minutes_is_not_wanted_any_more() {
        let pending = PendingAction::new("record-dialog".into());
        let after = |seconds| pending.clone().still_wanted(pending.asked + Duration::from_secs(seconds));
        assert_eq!(after(20).as_deref(), Some("record-dialog"));
        assert_eq!(after(180), None);
        // The clock of the computer was set back: nobody knows how long it waited.
        assert_eq!(pending.clone().still_wanted(pending.asked - Duration::from_secs(60)), None);
    }

    /// Saved on a 4K display that is not there any more, and given back as it was.
    #[test]
    fn a_window_from_a_larger_display_fits_the_screen_it_opens_on() {
        let (frame, laptop) = (PhysicalSize::new(0, 56), PhysicalSize::new(2880, 1726));
        assert_eq!(inside(PhysicalSize::new(3600, 2000), frame, laptop), PhysicalSize::new(2880, 1670));
        assert_eq!(inside(PhysicalSize::new(2400, 1600), frame, laptop), PhysicalSize::new(2400, 1600));
    }

    /// 1366x768, or 1920x1080 at 150%, has less room than the window asks for.
    #[test]
    fn the_main_window_opens_inside_a_small_screen() {
        use tauri::utils::config::PreventOverflowConfig;
        assert!(matches!(main_window_config().prevent_overflow, Some(PreventOverflowConfig::Enable(true))));
    }

    /// The close button, through the loop of the app.
    #[cfg(target_os = "macos")]
    #[test]
    fn on_a_mac_the_closed_window_stays_and_the_app_with_it() {
        let mut asked = false;
        mock_app().run(move |app, event| {
            stay_in_dock(app, &event);
            let window = app.get_webview_window(MAIN_LABEL);
            match event {
                RunEvent::Ready => window.unwrap().close().unwrap(),
                // The request to close is behind: from here only `destroy` can end this loop, with its last window.
                RunEvent::MainEventsCleared => {
                    asked = true;
                    window.unwrap().destroy().unwrap();
                }
                RunEvent::ExitRequested { code, .. } => {
                    assert!(asked, "closing took the window away");
                    assert!(outlives_its_windows(code, within_reach(app)), "without a window and without a tray");
                }
                _ => {}
            }
        });
    }

    #[test]
    fn closing_the_main_window_quits_only_when_nothing_can_reopen_it() {
        assert_eq!(after_main_closed(true), AfterMainClosed::KeepRunning);
        assert_eq!(after_main_closed(false), AfterMainClosed::Quit);
        // With nothing being recorded the main window is the last one.
        assert!(outlives_its_windows(None, true));
        assert!(!outlives_its_windows(None, false));
        assert!(!outlives_its_windows(Some(0), true), "Quit MyNotes");
    }

    #[test]
    fn reads_both_argument_forms_and_only_known_actions() {
        assert_eq!(parse_action(&["mynotes-desktop", "--action", "record-dialog"]), Some("record-dialog".into()));
        assert_eq!(parse_action(&["mynotes-desktop", "--action=show"]), Some("show".into()));
        assert_eq!(parse_action(&["mynotes-desktop", "--action", "rm -rf"]), None);
        assert_eq!(parse_action(&["mynotes-desktop", "--action", RECORD_SHORTCUT_ACTION]), None, "it can stop one");
        assert_eq!(parse_action(&["mynotes-desktop", "--action"]), None);
        assert_eq!(parse_action::<&str>(&[]), None);
    }
}
