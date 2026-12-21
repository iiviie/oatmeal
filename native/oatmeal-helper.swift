import Foundation
import CoreAudio
import AudioToolbox
import AVFoundation
import CoreGraphics
import AppKit

// MARK: - JSON Helpers

let stdoutLock = NSLock()

func emitJSON(_ dict: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: dict, options: []),
       let str = String(data: data, encoding: .utf8) {
        stdoutLock.lock()
        print(str)
        fflush(stdout)
        stdoutLock.unlock()
    }
}

func logError(_ message: String) {
    fputs(message + "\n", stderr)
}

// MARK: - CoreAudio Property Helpers

func getProcessObjectList() -> [AudioObjectID] {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyProcessObjectList,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var dataSize: UInt32 = 0
    let status1 = AudioObjectGetPropertyDataSize(
        AudioObjectID(kAudioObjectSystemObject),
        &address,
        0,
        nil,
        &dataSize
    )
    guard status1 == noErr, dataSize > 0 else { return [] }
    let count = Int(dataSize) / MemoryLayout<AudioObjectID>.size
    var list = [AudioObjectID](repeating: 0, count: count)
    let status2 = AudioObjectGetPropertyData(
        AudioObjectID(kAudioObjectSystemObject),
        &address,
        0,
        nil,
        &dataSize,
        &list
    )
    guard status2 == noErr else { return [] }
    return list
}

func getAudioProcessPID(_ objectID: AudioObjectID) -> pid_t? {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioProcessPropertyPID,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var pid: pid_t = 0
    var size = UInt32(MemoryLayout<pid_t>.size)
    let status = AudioObjectGetPropertyData(objectID, &address, 0, nil, &size, &pid)
    return status == noErr ? pid : nil
}

func getAudioProcessBundleID(_ objectID: AudioObjectID) -> String {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioProcessPropertyBundleID,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var cfStr: Unmanaged<CFString>? = nil
    var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
    let status = AudioObjectGetPropertyData(objectID, &address, 0, nil, &size, &cfStr)
    guard status == noErr, let unmanaged = cfStr else { return "" }
    return unmanaged.takeRetainedValue() as String
}

func getAudioProcessBool(_ objectID: AudioObjectID, selector: AudioObjectPropertySelector) -> Bool {
    var address = AudioObjectPropertyAddress(
        mSelector: selector,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var value: UInt32 = 0
    var size = UInt32(MemoryLayout<UInt32>.size)
    let status = AudioObjectGetPropertyData(objectID, &address, 0, nil, &size, &value)
    return status == noErr && value != 0
}

func getAudioObjectIDForPID(_ pid: pid_t) -> AudioObjectID? {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyTranslatePIDToProcessObject,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var inPID = pid
    var outObjectID: AudioObjectID = kAudioObjectUnknown
    var size = UInt32(MemoryLayout<AudioObjectID>.size)
    let status = AudioObjectGetPropertyData(
        AudioObjectID(kAudioObjectSystemObject),
        &address,
        UInt32(MemoryLayout<pid_t>.size),
        &inPID,
        &size,
        &outObjectID
    )
    if status == noErr && outObjectID != kAudioObjectUnknown {
        return outObjectID
    }
    return nil
}

func getProcessPath(_ pid: pid_t) -> String {
    var buffer = [CChar](repeating: 0, count: 4096)
    let len = proc_pidpath(pid, &buffer, UInt32(buffer.count))
    if len > 0 {
        let bytes = buffer.prefix(Int(len)).map { UInt8(bitPattern: $0) }
        return String(decoding: bytes, as: UTF8.self)
    }
    return ""
}

func inferAppInfo(pid: pid_t, coreAudioBundleID: String) -> (bundleId: String, appName: String) {
    if let running = NSRunningApplication(processIdentifier: pid) {
        let bId = running.bundleIdentifier ?? coreAudioBundleID
        let name = running.localizedName ?? ""
        if !bId.isEmpty || !name.isEmpty {
            return (bId, name)
        }
    }
    let path = getProcessPath(pid)
    var bundleId = coreAudioBundleID
    var appName = ""
    if let range = path.range(of: ".app/") {
        let appPath = String(path[..<range.lowerBound]) + ".app"
        appName = URL(fileURLWithPath: appPath).deletingPathExtension().lastPathComponent
        if bundleId.isEmpty, let bundle = Bundle(path: appPath), let id = bundle.bundleIdentifier {
            bundleId = id
        }
    } else if !path.isEmpty {
        appName = URL(fileURLWithPath: path).lastPathComponent
    }
    return (bundleId, appName)
}

func isAnyInputDeviceRunning() -> Bool {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDevices,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var dataSize: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &dataSize) == noErr,
          dataSize > 0 else { return false }
    let count = Int(dataSize) / MemoryLayout<AudioDeviceID>.size
    var devices = [AudioDeviceID](repeating: 0, count: count)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &dataSize, &devices) == noErr else {
        return false
    }
    for dev in devices {
        // Check if device has input streams
        var streamAddr = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyStreams,
            mScope: kAudioDevicePropertyScopeInput,
            mElement: kAudioObjectPropertyElementMain
        )
        var streamSize: UInt32 = 0
        if AudioObjectGetPropertyDataSize(dev, &streamAddr, 0, nil, &streamSize) == noErr, streamSize > 0 {
            var runAddr = AudioObjectPropertyAddress(
                mSelector: kAudioDevicePropertyDeviceIsRunningSomewhere,
                mScope: kAudioObjectPropertyScopeGlobal,
                mElement: kAudioObjectPropertyElementMain
            )
            var isRunning: UInt32 = 0
            var runSize = UInt32(MemoryLayout<UInt32>.size)
            if AudioObjectGetPropertyData(dev, &runAddr, 0, nil, &runSize, &isRunning) == noErr, isRunning != 0 {
                return true
            }
        }
    }
    return false
}

func getDefaultOutputDeviceUID() -> String? {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDefaultSystemOutputDevice,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var deviceID: AudioDeviceID = kAudioObjectUnknown
    var size = UInt32(MemoryLayout<AudioDeviceID>.size)
    var status = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &deviceID)
    if status != noErr || deviceID == kAudioObjectUnknown {
        address.mSelector = kAudioHardwarePropertyDefaultOutputDevice
        status = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &deviceID)
    }
    guard status == noErr, deviceID != kAudioObjectUnknown else { return nil }

    var uidAddr = AudioObjectPropertyAddress(
        mSelector: kAudioDevicePropertyDeviceUID,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var cfUID: Unmanaged<CFString>? = nil
    var uidSize = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
    guard AudioObjectGetPropertyData(deviceID, &uidAddr, 0, nil, &uidSize, &cfUID) == noErr,
          let unmanaged = cfUID else {
        return nil
    }
    return unmanaged.takeRetainedValue() as String
}

func getDefaultInputDeviceID() -> AudioDeviceID {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDefaultInputDevice,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var deviceID: AudioDeviceID = kAudioObjectUnknown
    var size = UInt32(MemoryLayout<AudioDeviceID>.size)
    let status = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &deviceID)
    return status == noErr ? deviceID : kAudioObjectUnknown
}

func getDefaultInputDeviceName() -> String {
    var address = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDefaultInputDevice,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var deviceID: AudioDeviceID = kAudioObjectUnknown
    var size = UInt32(MemoryLayout<AudioDeviceID>.size)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &deviceID) == noErr,
          deviceID != kAudioObjectUnknown else {
        return "Microphone"
    }
    var nameAddr = AudioObjectPropertyAddress(
        mSelector: kAudioObjectPropertyName,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var cfName: Unmanaged<CFString>? = nil
    var nameSize = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
    guard AudioObjectGetPropertyData(deviceID, &nameAddr, 0, nil, &nameSize, &cfName) == noErr,
          let unmanaged = cfName else {
        return "Microphone"
    }
    return unmanaged.takeRetainedValue() as String
}

// MARK: - Window Snapshot

let trackedOwnerKeywords = [
    "chrome", "brave", "safari", "arc", "edge", "firefox", "chromium", "slack", "dia", "opera", "vivaldi"
]

func collectRelevantWindows() -> [[String: Any]] {
    guard let infoList = CGWindowListCopyWindowInfo([.excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
        return []
    }
    var result: [[String: Any]] = []
    for info in infoList {
        let ownerName = (info[kCGWindowOwnerName as String] as? String) ?? ""
        let lowerOwner = ownerName.lowercased()
        let matches = trackedOwnerKeywords.contains { lowerOwner.contains($0) }
        if !matches { continue }

        let layer = (info[kCGWindowLayer as String] as? Int) ?? 0
        if layer != 0 && !lowerOwner.contains("slack") { continue }

        let bounds = info[kCGWindowBounds as String] as? [String: Any]
        let width = (bounds?["Width"] as? Double) ?? 0
        let height = (bounds?["Height"] as? Double) ?? 0
        if width < 80 || height < 40 { continue }

        let ownerPID = (info[kCGWindowOwnerPID as String] as? pid_t) ?? 0
        let title = (info[kCGWindowName as String] as? String) ?? ""
        let appInfo = inferAppInfo(pid: ownerPID, coreAudioBundleID: "")
        result.append([
            "ownerName": ownerName,
            "ownerPid": Int(ownerPID),
            "bundleId": appInfo.bundleId,
            "title": title,
            "layer": layer,
            "width": Int(width),
            "height": Int(height)
        ])
    }
    return result
}

func collectAudioProcesses() -> [[String: Any]] {
    let list = getProcessObjectList()
    var result: [[String: Any]] = []
    for objID in list {
        guard let pid = getAudioProcessPID(objID) else { continue }
        let isInput = getAudioProcessBool(objID, selector: kAudioProcessPropertyIsRunningInput)
        let isOutput = getAudioProcessBool(objID, selector: kAudioProcessPropertyIsRunningOutput)
        if !isInput && !isOutput { continue }

        let caBundle = getAudioProcessBundleID(objID)
        let info = inferAppInfo(pid: pid, coreAudioBundleID: caBundle)
        result.append([
            "pid": Int(pid),
            "bundleId": info.bundleId,
            "appName": info.appName,
            "isRunningInput": isInput,
            "isRunningOutput": isOutput
        ])
    }
    return result
}

// MARK: - Watch Command

func runWatch() {
    let queue = DispatchQueue(label: "com.oatmeal.watch")

    func emitSnapshot() {
        let processes = collectAudioProcesses()
        let windows = collectRelevantWindows()
        let runningApps = NSWorkspace.shared.runningApplications.compactMap { app -> String? in
            guard let id = app.bundleIdentifier else { return nil }
            let lower = id.lowercased()
            if lower.contains("chrome") || lower.contains("brave") || lower.contains("safari") ||
               lower.contains("arc") || lower.contains("edge") || lower.contains("slack") ||
               lower.contains("firefox") || lower.contains("vivaldi") {
                return id
            }
            return nil
        }

        emitJSON([
            "type": "snapshot",
            "ts": Int64(Date().timeIntervalSince1970 * 1000),
            "anyInputRunning": isAnyInputDeviceRunning(),
            "defaultInputDevice": getDefaultInputDeviceName(),
            "audioProcesses": processes,
            "windows": windows,
            "runningMeetingApps": Array(Set(runningApps))
        ])
    }

    // Listen to CoreAudio process list changes
    var listAddr = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyProcessObjectList,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    AudioObjectAddPropertyListenerBlock(
        AudioObjectID(kAudioObjectSystemObject),
        &listAddr,
        queue
    ) { _, _ in
        emitSnapshot()
    }

    // Also poll every 1.5s to catch input/output state transitions & window changes reliably
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now(), repeating: .milliseconds(1500))
    timer.setEventHandler {
        // Reparented to launchd: Oatmeal is gone, so don't linger as an orphan
        if getppid() == 1 { exit(0) }
        emitSnapshot()
    }
    timer.resume()

    emitJSON(["type": "ready", "mode": "watch"])
    dispatchMain()
}

// MARK: - Permissions Command

func runPermissions(requestMic: Bool, requestSystem: Bool) {
    let micStatusRaw = AVCaptureDevice.authorizationStatus(for: .audio)
    var micStatus: String
    switch micStatusRaw {
    case .authorized: micStatus = "authorized"
    case .denied: micStatus = "denied"
    case .restricted: micStatus = "restricted"
    case .notDetermined: micStatus = "notDetermined"
    @unknown default: micStatus = "notDetermined"
    }

    if requestMic && micStatusRaw == .notDetermined {
        let sem = DispatchSemaphore(value: 0)
        AVCaptureDevice.requestAccess(for: .audio) { granted in
            micStatus = granted ? "authorized" : "denied"
            sem.signal()
        }
        _ = sem.wait(timeout: .now() + 30)
    }

    var systemAudioStatus = "unknown"
    var tapError: Int32 = 0
    if requestSystem {
        let tapDesc = CATapDescription(stereoGlobalTapButExcludeProcesses: [])
        tapDesc.muteBehavior = .unmuted
        tapDesc.isPrivate = true
        var tapID: AudioObjectID = kAudioObjectUnknown
        let status = AudioHardwareCreateProcessTap(tapDesc, &tapID)
        tapError = status
        if status == noErr && tapID != kAudioObjectUnknown {
            systemAudioStatus = "authorized"
            AudioHardwareDestroyProcessTap(tapID)
        } else {
            systemAudioStatus = "denied"
        }
    } else {
        // ScreenCapture preflight gives a useful non-prompting signal; CoreAudio Process Tap uses Audio Capture TCC
        let screenAccess = CGPreflightScreenCaptureAccess()
        systemAudioStatus = screenAccess ? "authorized" : "notDetermined"
    }

    emitJSON([
        "type": "permissions",
        "microphone": micStatus,
        "systemAudio": systemAudioStatus,
        "tapStatus": Int(tapError),
        "defaultInputDevice": getDefaultInputDeviceName()
    ])
}

// MARK: - Dual-Stem Audio Recorder

/// AVAudioFile only fills in the WAV sizes on close, so a crash or kill would leave a file that reads as empty.
func updateWavHeaderSizes(url: URL) {
    let fd = open(url.path, O_RDWR)
    guard fd >= 0 else { return }
    defer { close(fd) }
    let fileSize = Int64(lseek(fd, 0, SEEK_END))

    func readBytes(at offset: Int64, count: Int) -> [UInt8]? {
        var bytes = [UInt8](repeating: 0, count: count)
        return pread(fd, &bytes, count, off_t(offset)) == count ? bytes : nil
    }
    func writeSize(_ value: Int64, at offset: Int64) {
        var le = UInt32(clamping: value).littleEndian
        _ = pwrite(fd, &le, 4, off_t(offset))
    }

    guard let riff = readBytes(at: 0, count: 12),
          Array(riff[0..<4]) == Array("RIFF".utf8), Array(riff[8..<12]) == Array("WAVE".utf8) else { return }
    var offset: Int64 = 12
    while let chunk = readBytes(at: offset, count: 8) {
        if Array(chunk[0..<4]) == Array("data".utf8) {
            writeSize(fileSize - offset - 8, at: offset + 4)
            writeSize(fileSize - 8, at: 4)
            return
        }
        let size = Int64(chunk[4]) | Int64(chunk[5]) << 8 | Int64(chunk[6]) << 16 | Int64(chunk[7]) << 24
        offset += 8 + size + (size & 1)
    }
}

/// Appends one stem to disk on its own queue, padding gaps with silence so both stems share a timeline.
final class StemWriter: @unchecked Sendable {
    private let name: String
    private let queue: DispatchQueue
    private let originNs: UInt64
    private var file: AVAudioFile?
    private var framesWritten: Int64 = 0
    private var realignNext = true
    private var reportedFailure = false
    private var framesAtLastHeader: Int64 = 0

    init(name: String, file: AVAudioFile, originNs: UInt64) {
        self.name = name
        self.file = file
        self.originNs = originNs
        self.queue = DispatchQueue(label: "com.oatmeal.\(name).write", qos: .userInitiated)
    }

    func append(_ buffer: AVAudioPCMBuffer) {
        let now = DispatchTime.now().uptimeNanoseconds
        queue.async {
            guard let file = self.file else { return }
            let rate = file.processingFormat.sampleRate
            let elapsed = Double(now - min(now, self.originNs)) / 1_000_000_000
            let gap = Int64(elapsed * rate) - Int64(buffer.frameLength) - self.framesWritten
            // Tight after a (re)start, loose while running so callback jitter never inserts silence
            let tolerance = Int64(rate * (self.realignNext ? 0.02 : 0.5))
            self.realignNext = false
            do {
                if gap > tolerance { try self.writeSilence(frames: gap, to: file) }
                try file.write(from: buffer)
                self.framesWritten += Int64(buffer.frameLength)
                if Double(self.framesWritten - self.framesAtLastHeader) >= rate * 2 {
                    self.framesAtLastHeader = self.framesWritten
                    updateWavHeaderSizes(url: file.url)
                }
            } catch {
                if !self.reportedFailure {
                    self.reportedFailure = true
                    emitJSON([
                        "type": "warning",
                        "code": "\(self.name)_write_error",
                        "message": "Could not save \(self.name) audio: \(error.localizedDescription)"
                    ])
                }
            }
        }
    }

    func markRestarted() {
        queue.async { self.realignNext = true }
    }

    /// Writes everything still queued, then closes the file so its WAV header is final.
    func finish() {
        queue.sync { self.file = nil }
    }

    private func writeSilence(frames: Int64, to file: AVAudioFile) throws {
        guard let silence = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 16384) else { return }
        for buf in UnsafeMutableAudioBufferListPointer(silence.mutableAudioBufferList) {
            if let data = buf.mData {
                memset(data, 0, Int(silence.frameCapacity) * MemoryLayout<Float>.size)
            }
        }
        var left = frames
        while left > 0 {
            silence.frameLength = AVAudioFrameCount(min(left, Int64(silence.frameCapacity)))
            try file.write(from: silence)
            framesWritten += Int64(silence.frameLength)
            left -= Int64(silence.frameLength)
        }
    }
}

final class DualStemRecorder: @unchecked Sendable {
    let outDir: URL
    let sampleRate: Double = 48000.0

    private var tapID: AudioObjectID = kAudioObjectUnknown
    private var aggregateDeviceID: AudioObjectID = kAudioObjectUnknown
    private var ioProcID: AudioDeviceIOProcID? = nil
    private var systemWriter: StemWriter? = nil
    private var tapSampleRate: Double = 0
    private var outputUID: String? = nil

    private var micEngine: AVAudioEngine? = nil
    private var micWriter: StemWriter? = nil
    private var micDeviceID: AudioDeviceID = kAudioObjectUnknown

    private let stateLock = NSLock()
    private var currentMicRMS: Float = 0
    private var currentSystemRMS: Float = 0
    private var systemSamplesWritten: Int64 = 0
    private var micSamplesWritten: Int64 = 0
    private var isStopping = false
    private var startTime = Date()
    private var levelTimer: DispatchSourceTimer? = nil

    // Serializes capture start, device-change restarts and teardown
    private let controlQueue = DispatchQueue(label: "com.oatmeal.record.control", qos: .userInitiated)
    private var healthTimer: DispatchSourceTimer? = nil
    private var originNs: UInt64 = 0
    private var micLastFrames: Int64 = 0
    private var micLastProgress = DispatchTime.now()
    private var micLastAttempt = DispatchTime.now()
    private var systemLastAttempt = DispatchTime.now()

    init(outDir: URL) {
        self.outDir = outDir
    }

    func start() -> Bool {
        do {
            try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
        } catch {
            emitJSON(["type": "error", "message": "Failed to create output dir: \(error.localizedDescription)"])
            return false
        }

        startTime = Date()
        originNs = DispatchTime.now().uptimeNanoseconds
        let (sysOk, micOk) = controlQueue.sync { (startSystemAudioCapture(), startMicrophoneCapture()) }

        if !micOk && !sysOk {
            emitJSON(["type": "error", "message": "Could not start either Microphone or System Audio capture."])
            return false
        }

        emitJSON([
            "type": "started",
            "micActive": micOk,
            "systemActive": sysOk,
            "micDevice": getDefaultInputDeviceName(),
            "outDir": outDir.path
        ])

        // Emit live RMS audio levels every 80ms (~12.5Hz; UI interpolates smoothly at 30fps)
        let timer = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
        timer.schedule(deadline: .now() + .milliseconds(80), repeating: .milliseconds(80))
        timer.setEventHandler { [weak self] in
            guard let self = self else { return }
            self.stateLock.lock()
            let mic = self.currentMicRMS
            let sys = self.currentSystemRMS
            let sysFrames = self.systemSamplesWritten
            let micFrames = self.micSamplesWritten
            self.currentMicRMS *= 0.45
            self.currentSystemRMS *= 0.45
            self.stateLock.unlock()

            let elapsed = Date().timeIntervalSince(self.startTime)
            emitJSON([
                "type": "levels",
                "mic": Double(mic),
                "system": Double(sys),
                "elapsedSec": elapsed,
                "micFrames": micFrames,
                "systemFrames": sysFrames
            ])
        }
        timer.resume()
        self.levelTimer = timer

        let health = DispatchSource.makeTimerSource(queue: controlQueue)
        health.schedule(deadline: .now() + 1, repeating: 1)
        health.setEventHandler { [weak self] in
            self?.recoverFromDeviceChanges(mic: micOk, system: sysOk)
        }
        health.resume()
        self.healthTimer = health
        return true
    }

    /// Connecting or removing headphones stops the engine or orphans the tap's clock device; rebuild
    /// whichever side broke and keep appending to the same file.
    private func recoverFromDeviceChanges(mic: Bool, system: Bool) {
        let now = DispatchTime.now()

        // Restarting while the permission prompt is still open would only ask again
        if mic && AVCaptureDevice.authorizationStatus(for: .audio) == .authorized {
            stateLock.lock()
            let frames = micSamplesWritten
            stateLock.unlock()
            if frames != micLastFrames {
                micLastFrames = frames
                micLastProgress = now
            }
            let broken = micEngine?.isRunning != true
                || getDefaultInputDeviceID() != micDeviceID
                || now > micLastProgress + 4
            if broken && now > micLastAttempt + 2 {
                micLastAttempt = now
                micLastProgress = now
                stopMicrophone()
                _ = startMicrophoneCapture(quiet: true)
            }
        }

        if system {
            let broken = ioProcID == nil
                || getDefaultOutputDeviceUID() != outputUID
                || currentTapSampleRate() != tapSampleRate
            if broken && now > systemLastAttempt + 2 {
                systemLastAttempt = now
                cleanupSystemAudio()
                _ = startSystemAudioCapture(quiet: true)
            }
        }
    }

    private func currentTapSampleRate() -> Double {
        readTapFormat(tapID)?.mSampleRate ?? 0
    }

    private func readTapFormat(_ id: AudioObjectID) -> AudioStreamBasicDescription? {
        var address = AudioObjectPropertyAddress(
            mSelector: kAudioTapPropertyFormat,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var asbd = AudioStreamBasicDescription()
        var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        guard AudioObjectGetPropertyData(id, &address, 0, nil, &size, &asbd) == noErr else { return nil }
        return asbd
    }

    private func stopMicrophone() {
        guard let engine = micEngine else { return }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        micEngine = nil
    }

    private func startMicrophoneCapture(quiet: Bool = false) -> Bool {
        let auth = AVCaptureDevice.authorizationStatus(for: .audio)
        if auth == .denied || auth == .restricted {
            if !quiet { emitJSON(["type": "warning", "code": "mic_denied", "message": "Microphone permission denied"]) }
            return false
        }

        let engine = AVAudioEngine()
        let inputNode = engine.inputNode
        let hwFormat = inputNode.outputFormat(forBus: 0)
        guard hwFormat.sampleRate > 0 && hwFormat.channelCount > 0 else {
            if !quiet { emitJSON(["type": "warning", "code": "mic_unavailable", "message": "No active microphone input format"]) }
            return false
        }

        guard let outFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 1, interleaved: false) else {
            return false
        }

        let fileSettings: [String: Any] = [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: sampleRate,
            AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 16,
            AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false
        ]

        if micWriter == nil {
            do {
                let file = try AVAudioFile(forWriting: outDir.appendingPathComponent("mic.wav"), settings: fileSettings, commonFormat: .pcmFormatFloat32, interleaved: false)
                micWriter = StemWriter(name: "mic", file: file, originNs: originNs)
            } catch {
                if !quiet { emitJSON(["type": "warning", "code": "mic_file_error", "message": error.localizedDescription]) }
                return false
            }
        }
        micWriter?.markRestarted()
        let writer = micWriter
        micDeviceID = getDefaultInputDeviceID()

        // A nil tap format can't mismatch the hardware mid device change (a mismatch raises and kills the process)
        var converter: AVAudioConverter? = nil
        inputNode.installTap(onBus: 0, bufferSize: 1024, format: nil) { [weak self] buffer, _ in
            if converter?.inputFormat != buffer.format {
                converter = AVAudioConverter(from: buffer.format, to: outFormat)
            }
            guard let self = self, let converter = converter, let writer = writer else { return }
            self.handleMicBuffer(buffer, converter: converter, outFormat: outFormat, writer: writer)
        }

        do {
            engine.prepare()
            try engine.start()
            self.micEngine = engine
            return true
        } catch {
            if !quiet { emitJSON(["type": "warning", "code": "mic_start_error", "message": error.localizedDescription]) }
            return false
        }
    }

    private func handleMicBuffer(_ buffer: AVAudioPCMBuffer, converter: AVAudioConverter, outFormat: AVAudioFormat, writer: StemWriter) {
        let ratio = outFormat.sampleRate / buffer.format.sampleRate
        let outCapacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 64
        guard let outBuffer = AVAudioPCMBuffer(pcmFormat: outFormat, frameCapacity: outCapacity) else { return }

        var provided = false
        var convError: NSError? = nil
        let status = converter.convert(to: outBuffer, error: &convError) { _, outStatus in
            if provided {
                outStatus.pointee = .noDataNow
                return nil
            }
            provided = true
            outStatus.pointee = .haveData
            return buffer
        }

        if status == .error || outBuffer.frameLength == 0 { return }

        let rms = computeRMS(buffer: outBuffer)
        stateLock.lock()
        if rms > currentMicRMS { currentMicRMS = rms }
        micSamplesWritten += Int64(outBuffer.frameLength)
        stateLock.unlock()

        writer.append(outBuffer)
    }

    private func startSystemAudioCapture(quiet: Bool = false) -> Bool {
        var excludeList: [AudioObjectID] = []
        if let selfObjID = getAudioObjectIDForPID(getpid()) {
            excludeList.append(selfObjID)
        }
        // Also exclude parent Electron process so playing back recordings inside Oatmeal doesn't loop
        let parentPID = getppid()
        if parentPID > 1, let parentObjID = getAudioObjectIDForPID(parentPID) {
            excludeList.append(parentObjID)
        }

        let tapDesc = CATapDescription(stereoGlobalTapButExcludeProcesses: excludeList)
        tapDesc.muteBehavior = .unmuted
        tapDesc.isPrivate = true

        var createdTapID: AudioObjectID = kAudioObjectUnknown
        let tapStatus = AudioHardwareCreateProcessTap(tapDesc, &createdTapID)
        guard tapStatus == noErr && createdTapID != kAudioObjectUnknown else {
            if !quiet { emitJSON([
                "type": "warning",
                "code": "system_tap_failed",
                "message": "CoreAudio Process Tap failed (OSStatus \(tapStatus)). Grant System Audio Recording permission in System Settings."
            ]) }
            return false
        }
        self.tapID = createdTapID

        guard var tapASBD = readTapFormat(createdTapID), tapASBD.mSampleRate > 0 else {
            if !quiet { emitJSON(["type": "warning", "code": "system_format_failed", "message": "Could not read tap stream format"]) }
            cleanupSystemAudio()
            return false
        }
        self.tapSampleRate = tapASBD.mSampleRate

        guard let inFormat = AVAudioFormat(streamDescription: &tapASBD),
              let outFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 2, interleaved: false),
              let converter = AVAudioConverter(from: inFormat, to: outFormat) else {
            cleanupSystemAudio()
            return false
        }
        let fileSettings: [String: Any] = [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: sampleRate,
            AVNumberOfChannelsKey: 2,
            AVLinearPCMBitDepthKey: 16,
            AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false
        ]
        if systemWriter == nil {
            do {
                let file = try AVAudioFile(forWriting: outDir.appendingPathComponent("system.wav"), settings: fileSettings, commonFormat: .pcmFormatFloat32, interleaved: false)
                systemWriter = StemWriter(name: "system", file: file, originNs: originNs)
            } catch {
                if !quiet { emitJSON(["type": "warning", "code": "system_file_error", "message": error.localizedDescription]) }
                cleanupSystemAudio()
                return false
            }
        }
        systemWriter?.markRestarted()
        let writer = systemWriter

        // Create private CoreAudio Aggregate Device wrapping the tap + default output clock
        let aggUID = "com.oatmeal.aggregate.\(UUID().uuidString)"
        var aggDesc: [String: Any] = [
            kAudioAggregateDeviceNameKey as String: "Oatmeal System Audio Tap",
            kAudioAggregateDeviceUIDKey as String: aggUID,
            kAudioAggregateDeviceIsPrivateKey as String: true,
            kAudioAggregateDeviceIsStackedKey as String: false,
            kAudioAggregateDeviceTapAutoStartKey as String: true,
            kAudioAggregateDeviceTapListKey as String: [
                [
                    kAudioSubTapUIDKey as String: tapDesc.uuid.uuidString,
                    kAudioSubTapDriftCompensationKey as String: true
                ]
            ]
        ]
        self.outputUID = getDefaultOutputDeviceUID()
        if let outputUID = self.outputUID {
            aggDesc[kAudioAggregateDeviceMainSubDeviceKey as String] = outputUID
            aggDesc[kAudioAggregateDeviceClockDeviceKey as String] = outputUID
            aggDesc[kAudioAggregateDeviceSubDeviceListKey as String] = [
                [kAudioSubDeviceUIDKey as String: outputUID]
            ]
        }

        var aggID: AudioObjectID = kAudioObjectUnknown
        let aggStatus = AudioHardwareCreateAggregateDevice(aggDesc as CFDictionary, &aggID)
        guard aggStatus == noErr && aggID != kAudioObjectUnknown else {
            if !quiet { emitJSON(["type": "warning", "code": "aggregate_failed", "message": "Failed to create CoreAudio aggregate device (\(aggStatus))"]) }
            cleanupSystemAudio()
            return false
        }
        self.aggregateDeviceID = aggID

        let ioQueue = DispatchQueue(label: "com.oatmeal.tap.io", qos: .userInteractive)
        var procID: AudioDeviceIOProcID? = nil
        let procStatus = AudioDeviceCreateIOProcIDWithBlock(&procID, aggID, ioQueue) { [weak self] _, inInputData, _, _, _ in
            guard let self = self, let writer = writer else { return }
            self.handleSystemAudioBuffer(inInputData, inFormat: inFormat, outFormat: outFormat, converter: converter, writer: writer)
        }
        guard procStatus == noErr, let validProcID = procID else {
            if !quiet { emitJSON(["type": "warning", "code": "ioproc_failed", "message": "Failed to create CoreAudio IOProc (\(procStatus))"]) }
            cleanupSystemAudio()
            return false
        }
        self.ioProcID = validProcID

        let startStatus = AudioDeviceStart(aggID, validProcID)
        guard startStatus == noErr else {
            if !quiet { emitJSON(["type": "warning", "code": "device_start_failed", "message": "Failed to start CoreAudio tap device (\(startStatus))"]) }
            cleanupSystemAudio()
            return false
        }

        return true
    }

    private func handleSystemAudioBuffer(
        _ inputListPtr: UnsafePointer<AudioBufferList>,
        inFormat: AVAudioFormat,
        outFormat: AVAudioFormat,
        converter: AVAudioConverter,
        writer: StemWriter
    ) {
        let abl = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: inputListPtr))
        guard let firstBuf = abl.first, firstBuf.mData != nil, firstBuf.mDataByteSize > 0 else { return }

        let bytesPerFrame = inFormat.streamDescription.pointee.mBytesPerFrame
        guard bytesPerFrame > 0 else { return }
        let frameCount = firstBuf.mDataByteSize / bytesPerFrame
        guard frameCount > 0 else { return }

        guard let inPCM = AVAudioPCMBuffer(pcmFormat: inFormat, frameCapacity: frameCount) else { return }
        inPCM.frameLength = frameCount

        let dstList = UnsafeMutableAudioBufferListPointer(inPCM.mutableAudioBufferList)
        for i in 0..<min(abl.count, dstList.count) {
            if let src = abl[i].mData, let dst = dstList[i].mData {
                let copyBytes = min(Int(abl[i].mDataByteSize), Int(dstList[i].mDataByteSize))
                memcpy(dst, src, copyBytes)
            }
        }

        let ratio = outFormat.sampleRate / inFormat.sampleRate
        let outCap = AVAudioFrameCount(Double(frameCount) * ratio) + 64
        guard let outPCM = AVAudioPCMBuffer(pcmFormat: outFormat, frameCapacity: outCap) else { return }

        var provided = false
        var convError: NSError? = nil
        let status = converter.convert(to: outPCM, error: &convError) { _, outStatus in
            if provided {
                outStatus.pointee = .noDataNow
                return nil
            }
            provided = true
            outStatus.pointee = .haveData
            return inPCM
        }

        if status == .error || outPCM.frameLength == 0 { return }

        let rms = computeRMS(buffer: outPCM)
        stateLock.lock()
        if rms > currentSystemRMS { currentSystemRMS = rms }
        systemSamplesWritten += Int64(outPCM.frameLength)
        stateLock.unlock()

        writer.append(outPCM)
    }

    private func computeRMS(buffer: AVAudioPCMBuffer) -> Float {
        guard let channelData = buffer.floatChannelData else { return 0 }
        let frames = Int(buffer.frameLength)
        guard frames > 0 else { return 0 }
        let channels = Int(buffer.format.channelCount)
        var sumSq: Float = 0
        for ch in 0..<channels {
            let ptr = channelData[ch]
            var i = 0
            while i < frames {
                let s = ptr[i]
                sumSq += s * s
                i += 2
            }
        }
        let sampleCount = Float((frames / 2) * channels)
        guard sampleCount > 0 else { return 0 }
        let rms = sqrt(sumSq / sampleCount)
        // Map RMS logarithmically to perceptual 0...1 range (-54dB to -3dB)
        let db = 20.0 * log10(max(rms, 1e-6))
        let normalized = (db + 54.0) / 51.0
        return min(max(normalized, 0), 1)
    }

    private func cleanupSystemAudio() {
        if aggregateDeviceID != kAudioObjectUnknown {
            if let procID = ioProcID {
                AudioDeviceStop(aggregateDeviceID, procID)
                AudioDeviceDestroyIOProcID(aggregateDeviceID, procID)
                ioProcID = nil
            }
            AudioHardwareDestroyAggregateDevice(aggregateDeviceID)
            aggregateDeviceID = kAudioObjectUnknown
        }
        if tapID != kAudioObjectUnknown {
            AudioHardwareDestroyProcessTap(tapID)
            tapID = kAudioObjectUnknown
        }
    }

    func stopAndFinalize() {
        stateLock.lock()
        if isStopping {
            stateLock.unlock()
            return
        }
        isStopping = true
        stateLock.unlock()

        levelTimer?.cancel()
        levelTimer = nil

        controlQueue.sync {
            healthTimer?.cancel()
            healthTimer = nil
            stopMicrophone()
            cleanupSystemAudio()
        }

        systemWriter?.finish()
        micWriter?.finish()

        let durationSec = Date().timeIntervalSince(startTime)
        let mixResult = mixAndGeneratePeaks(outDir: outDir, fallbackDuration: durationSec)

        emitJSON([
            "type": "stopped",
            "durationSec": mixResult.durationSec,
            "hasSystem": mixResult.hasSystem,
            "hasMic": mixResult.hasMic,
            "hasMixed": mixResult.hasMixed,
            "outDir": outDir.path
        ])
    }
}

// MARK: - Offline Mix & Waveform Peaks Generator

struct MixResult {
    let durationSec: Double
    let hasSystem: Bool
    let hasMic: Bool
    let hasMixed: Bool
}

func computePeaks(url: URL, barCount: Int = 120) -> ([Float], Double) {
    guard FileManager.default.fileExists(atPath: url.path),
          let file = try? AVAudioFile(forReading: url) else {
        return ([Float](repeating: 0.04, count: barCount), 0)
    }
    let totalFrames = Int(file.length)
    let sr = file.processingFormat.sampleRate
    guard totalFrames > 0, sr > 0 else {
        return ([Float](repeating: 0.04, count: barCount), 0)
    }

    let duration = Double(totalFrames) / sr
    let framesPerBar = max(1, totalFrames / barCount)
    var peaks = [Float](repeating: 0, count: barCount)

    let chunkFrames = 16384
    guard let buf = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(chunkFrames)) else {
        return (peaks, duration)
    }

    var currentFrame = 0
    while currentFrame < totalFrames {
        buf.frameLength = 0
        do {
            try file.read(into: buf)
        } catch {
            break
        }
        let n = Int(buf.frameLength)
        if n == 0 { break }
        let channels = Int(buf.format.channelCount)
        if let chData = buf.floatChannelData {
            for i in 0..<n {
                let barIdx = min(barCount - 1, (currentFrame + i) / framesPerBar)
                var sampleAbs: Float = 0
                for c in 0..<channels {
                    let v = abs(chData[c][i])
                    if v > sampleAbs { sampleAbs = v }
                }
                if sampleAbs > peaks[barIdx] {
                    peaks[barIdx] = sampleAbs
                }
            }
        }
        currentFrame += n
    }

    // Normalize relative to peak so quiet recordings still display readable waveforms
    let maxPeak = peaks.max() ?? 0
    if maxPeak > 0.01 {
        let scale = 1.0 / maxPeak
        for i in 0..<peaks.count {
            peaks[i] = max(0.05, min(1.0, pow(peaks[i] * scale, 0.72)))
        }
    } else {
        peaks = peaks.map { max(0.04, $0) }
    }

    return (peaks, duration)
}

func mixAndGeneratePeaks(outDir: URL, fallbackDuration: Double) -> MixResult {
    let sysURL = outDir.appendingPathComponent("system.wav")
    let micURL = outDir.appendingPathComponent("mic.wav")
    let mixedURL = outDir.appendingPathComponent("mixed.wav")
    let peaksURL = outDir.appendingPathComponent("peaks.json")

    let sysFile = try? AVAudioFile(forReading: sysURL)
    let micFile = try? AVAudioFile(forReading: micURL)

    let hasSystem = (sysFile?.length ?? 0) > 0
    let hasMic = (micFile?.length ?? 0) > 0
    var hasMixed = false

    let sampleRate = 48000.0
    let maxFrames = max(sysFile?.length ?? 0, micFile?.length ?? 0)

    if maxFrames > 0 {
        let outSettings: [String: Any] = [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: sampleRate,
            AVNumberOfChannelsKey: 2,
            AVLinearPCMBitDepthKey: 16,
            AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false
        ]
        // Mix to a side file so an interrupted mix never leaves an unreadable mixed.wav
        let partialURL = outDir.appendingPathComponent("mixed.partial.wav")
        var mixOk = false
        if let outFile = try? AVAudioFile(forWriting: partialURL, settings: outSettings, commonFormat: .pcmFormatFloat32, interleaved: false),
           let outFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 2, interleaved: false) {

            let chunk = 16384
            let sysBuf = sysFile.flatMap { AVAudioPCMBuffer(pcmFormat: $0.processingFormat, frameCapacity: AVAudioFrameCount(chunk)) }
            let micBuf = micFile.flatMap { AVAudioPCMBuffer(pcmFormat: $0.processingFormat, frameCapacity: AVAudioFrameCount(chunk)) }
            let outBuf = AVAudioPCMBuffer(pcmFormat: outFormat, frameCapacity: AVAudioFrameCount(chunk))

            var written: Int64 = 0
            var writeFailed = false
            while written < maxFrames, let dst = outBuf {
                let toRead = AVAudioFrameCount(min(Int64(chunk), maxFrames - written))
                var sysRead = 0
                if let sf = sysFile, let sb = sysBuf, sf.framePosition < sf.length {
                    sb.frameLength = 0
                    try? sf.read(into: sb, frameCount: toRead)
                    sysRead = Int(sb.frameLength)
                }

                var micRead = 0
                if let mf = micFile, let mb = micBuf, mf.framePosition < mf.length {
                    mb.frameLength = 0
                    try? mf.read(into: mb, frameCount: toRead)
                    micRead = Int(mb.frameLength)
                }

                let frameCount = max(sysRead, micRead)
                if frameCount == 0 { break }
                dst.frameLength = AVAudioFrameCount(frameCount)

                if let dstData = dst.floatChannelData {
                    let dstL = dstData[0]
                    let dstR = dstData[1]
                    let sysData = sysBuf?.floatChannelData
                    let sysCh = Int(sysFile?.processingFormat.channelCount ?? 0)
                    let micData = micBuf?.floatChannelData

                    for i in 0..<frameCount {
                        var sL: Float = 0
                        var sR: Float = 0
                        if i < sysRead, let sd = sysData {
                            sL = sd[0][i]
                            sR = sysCh > 1 ? sd[1][i] : sL
                        }
                        var m: Float = 0
                        if i < micRead, let md = micData {
                            m = md[0][i]
                        }
                        // Soft-clipped sum so neither voice nor remote call audio distorts
                        dstL[i] = tanh((sL + m) * 0.92)
                        dstR[i] = tanh((sR + m) * 0.92)
                    }
                    do {
                        try outFile.write(from: dst)
                    } catch {
                        logError("Mix write failed: \(error.localizedDescription)")
                        writeFailed = true
                        break
                    }
                }
                written += Int64(frameCount)
            }
            mixOk = written > 0 && !writeFailed
        }
        hasMixed = mixOk && rename(partialURL.path, mixedURL.path) == 0
        if !hasMixed { try? FileManager.default.removeItem(at: partialURL) }
    }

    let (allPeaks, mixedDur) = computePeaks(url: mixedURL)
    let (sysPeaks, sysDur) = computePeaks(url: sysURL)
    let (micPeaks, micDur) = computePeaks(url: micURL)

    let durationSec = max(mixedDur, max(sysDur, micDur)) > 0 ? max(mixedDur, max(sysDur, micDur)) : fallbackDuration

    let peaksDict: [String: Any] = [
        "all": allPeaks.map { Double($0) },
        "system": sysPeaks.map { Double($0) },
        "mic": micPeaks.map { Double($0) }
    ]
    if let data = try? JSONSerialization.data(withJSONObject: peaksDict, options: []) {
        try? data.write(to: peaksURL)
    }

    return MixResult(durationSec: durationSec, hasSystem: hasSystem, hasMic: hasMic, hasMixed: hasMixed)
}

func runRecord(outDirPath: String) {
    let recorder = DualStemRecorder(outDir: URL(fileURLWithPath: outDirPath))
    // A dead parent breaks stdout; without this the next level update kills us before the WAVs are finalized
    signal(SIGPIPE, SIG_IGN)
    signal(SIGTERM, SIG_IGN)
    signal(SIGINT, SIG_IGN)

    // Serial, so a second stop request waits for the first to finish instead of exiting mid-mix
    let stopQueue = DispatchQueue(label: "com.oatmeal.record.stop", qos: .userInitiated)
    let stopAndExit = {
        recorder.stopAndFinalize()
        exit(0)
    }

    let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: stopQueue)
    termSource.setEventHandler(handler: stopAndExit)
    termSource.resume()

    let intSource = DispatchSource.makeSignalSource(signal: SIGINT, queue: stopQueue)
    intSource.setEventHandler(handler: stopAndExit)
    intSource.resume()

    guard stopQueue.sync(execute: { recorder.start() }) else {
        exit(1)
    }

    // Also listen for "stop\n" on stdin so Electron can trigger graceful finalization cross-platform style
    DispatchQueue.global().async {
        while let line = readLine() {
            if line.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "stop" {
                stopQueue.sync(execute: stopAndExit)
            }
        }
        // stdin EOF (parent closed pipe)
        stopQueue.sync(execute: stopAndExit)
    }

    dispatchMain()
}

// MARK: - CLI Entry Point

let args = CommandLine.arguments
if args.count < 2 {
    logError("Usage: oatmeal-helper <watch|record --out-dir <path>|permissions [--request-mic] [--request-system]>")
    exit(1)
}

switch args[1] {
case "watch":
    runWatch()
case "permissions":
    let reqMic = args.contains("--request-mic")
    let reqSys = args.contains("--request-system")
    runPermissions(requestMic: reqMic, requestSystem: reqSys)
case "record":
    if let idx = args.firstIndex(of: "--out-dir"), idx + 1 < args.count {
        runRecord(outDirPath: args[idx + 1])
    } else {
        logError("Missing --out-dir <path>")
        exit(1)
    }
default:
    logError("Unknown command: \(args[1])")
    exit(1)
}
