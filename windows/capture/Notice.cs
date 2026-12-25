using Windows.Data.Xml.Dom;
using Windows.UI.Notifications;

namespace MyNotes.Capture;

/// <summary>
/// A notification of Windows, for the student who has no window of MyNotes open. It takes no focus, and makes no sound:
/// it would be in the classroom, and in the recording.
/// </summary>
internal static class Notice
{
    // Windows shows it only in the name of a program of the Start menu: this is the link that setup/MyNotes.iss makes.
    private const string Program = "io.github.gabrizanni.mynotes.desktop";

    internal static void Show(string title, string text)
    {
        var content = new XmlDocument();
        content.LoadXml("<toast><visual><binding template=\"ToastGeneric\"><text/><text/></binding></visual><audio silent=\"true\"/></toast>");
        var lines = content.GetElementsByTagName("text");
        lines[0].InnerText = title;
        lines[1].InnerText = text;
        ToastNotificationManager.CreateToastNotifier(Program).Show(new ToastNotification(content));
    }
}
