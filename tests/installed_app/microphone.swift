// use:  the virtual cable becomes the microphone and the speaker of this computer.
// hear SECONDS FILE:  what the microphone hears, without MyNotes, and whether macOS lets this program hear it.
import AVFoundation
import CoreAudio

func fail(_ message: String) -> Never { fputs(message + "\n", stderr); exit(1) }
let system = AudioObjectID(kAudioObjectSystemObject)
func address(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
    AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
}
func devices() -> [(id: AudioDeviceID, name: String)] {
    var list = address(kAudioHardwarePropertyDevices), size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(system, &list, 0, nil, &size) == noErr else { return [] }
    var ids = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
    guard AudioObjectGetPropertyData(system, &list, 0, nil, &size, &ids) == noErr else { return [] }
    return ids.map { id in
        var property = address(kAudioObjectPropertyName), name: Unmanaged<CFString>?, length = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        let status = AudioObjectGetPropertyData(id, &property, 0, nil, &length, &name)
        return (id, status == noErr ? name?.takeRetainedValue() as String? ?? "?" : "?")
    }
}

let arguments = CommandLine.arguments
switch arguments.dropFirst().first {
case "use":
    var found: AudioDeviceID?
    for _ in 0..<30 {
        found = devices().first { $0.name.contains("BlackHole") }?.id
        if found != nil { break }
        sleep(1)
    }
    print("sound: \(devices().map(\.name).joined(separator: " | "))")
    guard var cable = found else { fail("This computer still has no microphone") }
    for selector in [kAudioHardwarePropertyDefaultInputDevice, kAudioHardwarePropertyDefaultOutputDevice, kAudioHardwarePropertyDefaultSystemOutputDevice] {
        var property = address(selector)
        let status = AudioObjectSetPropertyData(system, &property, 0, nil, UInt32(MemoryLayout<AudioDeviceID>.size), &cable)
        guard status == noErr else { fail("The cable is not the default device: \(status)") }
    }
    print("microphone: \(AVCaptureDevice.default(for: .audio)?.localizedName ?? "none")")
case "hear":
    guard arguments.count == 4, let seconds = Double(arguments[2]) else { fail("hear SECONDS FILE") }
    let permission = AVCaptureDevice.authorizationStatus(for: .audio)
    print("permission: \(["not asked", "restricted", "denied", "given"][permission.rawValue])")
    guard permission == .authorized else { fail("macOS does not let the programs of this computer hear the microphone") }
    let recorder = try AVAudioRecorder(url: URL(fileURLWithPath: arguments[3]), settings: [
        AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 48_000, AVNumberOfChannelsKey: 1, AVLinearPCMBitDepthKey: 16,
    ])
    guard recorder.record(forDuration: seconds) else { fail("The microphone did not start") }
    RunLoop.main.run(until: Date().addingTimeInterval(seconds + 1))
default: fail("use | hear SECONDS FILE")
}
