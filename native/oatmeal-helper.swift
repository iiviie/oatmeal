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
    FileHandle.standardError.write(Data((message + "\n").utf8))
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

final class DualStemRecorder: @unchecked Sendable {
    let outDir: URL
    let sampleRate: Double = 48000.0

    private var tapID: AudioObjectID = kAudioObjectUnknown
    private var aggregateDeviceID: AudioObjectID = kAudioObjectUnknown
    private var ioProcID: AudioDeviceIOProcID? = nil
    private var systemFile: AVAudioFile? = nil
    private var systemConverter: AVAudioConverter? = nil
    private var systemInputFormat: AVAudioFormat? = nil
    private var systemOutputFormat: AVAudioFormat? = nil

    private var micEngine: AVAudioEngine? = nil
    private var micFile: AVAudioFile? = nil
    private var micConverter: AVAudioConverter? = nil
    private var micOutputFormat: AVAudioFormat? = nil

    private let stateLock = NSLock()
    private var currentMicRMS: Float = 0
    private var currentSystemRMS: Float = 0
    private var systemSamplesWritten: Int64 = 0
    private var micSamplesWritten: Int64 = 0
    private var isStopping = false
    private var startTime = Date()
    private var levelTimer: DispatchSourceTimer? = nil

    private let systemWriteQueue = DispatchQueue(label: "com.oatmeal.system.write", qos: .userInitiated)
    private let micWriteQueue = DispatchQueue(label: "com.oatmeal.mic.write", qos: .userInitiated)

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
        let sysOk = startSystemAudioCapture()
        let micOk = startMicrophoneCapture()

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
        return true
    }

    private func startMicrophoneCapture() -> Bool {
        let auth = AVCaptureDevice.authorizationStatus(for: .audio)
        if auth == .denied || auth == .restricted {
            emitJSON(["type": "warning", "code": "mic_denied", "message": "Microphone permission denied"])
            return false
        }

        let engine = AVAudioEngine()
        let inputNode = engine.inputNode
        let hwFormat = inputNode.outputFormat(forBus: 0)
        guard hwFormat.sampleRate > 0 && hwFormat.channelCount > 0 else {
            emitJSON(["type": "warning", "code": "mic_unavailable", "message": "No active microphone input format"])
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

        let micURL = outDir.appendingPathComponent("mic.wav")
        do {
            self.micFile = try AVAudioFile(forWriting: micURL, settings: fileSettings, commonFormat: .pcmFormatFloat32, interleaved: false)
        } catch {
            emitJSON(["type": "warning", "code": "mic_file_error", "message": error.localizedDescription])
            return false
        }

        self.micOutputFormat = outFormat
        self.micConverter = AVAudioConverter(from: hwFormat, to: outFormat)

        inputNode.installTap(onBus: 0, bufferSize: 1024, format: hwFormat) { [weak self] buffer, _ in
            guard let self = self else { return }
            self.handleMicBuffer(buffer)
        }

        do {
            engine.prepare()
            try engine.start()
            self.micEngine = engine
            return true
        } catch {
            emitJSON(["type": "warning", "code": "mic_start_error", "message": error.localizedDescription])
            return false
        }
    }

    private func handleMicBuffer(_ buffer: AVAudioPCMBuffer) {
        guard let converter = self.micConverter, let outFormat = self.micOutputFormat else { return }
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

        micWriteQueue.async { [weak self] in
            guard let self = self, !self.isStopping else { return }
            try? self.micFile?.write(from: outBuffer)
        }
    }

    private func startSystemAudioCapture() -> Bool {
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
            emitJSON([
                "type": "warning",
                "code": "system_tap_failed",
                "message": "CoreAudio Process Tap failed (OSStatus \(tapStatus)). Grant System Audio Recording permission in System Settings."
            ])
            return false
        }
        self.tapID = createdTapID

        // Read tap format
        var formatAddr = AudioObjectPropertyAddress(
            mSelector: kAudioTapPropertyFormat,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var tapASBD = AudioStreamBasicDescription()
        var asbdSize = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        let fmtStatus = AudioObjectGetPropertyData(createdTapID, &formatAddr, 0, nil, &asbdSize, &tapASBD)
        guard fmtStatus == noErr, tapASBD.mSampleRate > 0 else {
            emitJSON(["type": "warning", "code": "system_format_failed", "message": "Could not read tap stream format (\(fmtStatus))"])
            cleanupSystemAudio()
            return false
        }

        guard let inFormat = AVAudioFormat(streamDescription: &tapASBD),
              let outFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 2, interleaved: false) else {
            cleanupSystemAudio()
            return false
        }
        self.systemInputFormat = inFormat
        self.systemOutputFormat = outFormat
        self.systemConverter = AVAudioConverter(from: inFormat, to: outFormat)

        let fileSettings: [String: Any] = [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: sampleRate,
            AVNumberOfChannelsKey: 2,
            AVLinearPCMBitDepthKey: 16,
            AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false
        ]
        let sysURL = outDir.appendingPathComponent("system.wav")
        do {
            self.systemFile = try AVAudioFile(forWriting: sysURL, settings: fileSettings, commonFormat: .pcmFormatFloat32, interleaved: false)
        } catch {
            emitJSON(["type": "warning", "code": "system_file_error", "message": error.localizedDescription])
            cleanupSystemAudio()
            return false
        }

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
        if let outputUID = getDefaultOutputDeviceUID() {
            aggDesc[kAudioAggregateDeviceMainSubDeviceKey as String] = outputUID
            aggDesc[kAudioAggregateDeviceClockDeviceKey as String] = outputUID
            aggDesc[kAudioAggregateDeviceSubDeviceListKey as String] = [
                [kAudioSubDeviceUIDKey as String: outputUID]
            ]
        }

        var aggID: AudioObjectID = kAudioObjectUnknown
        let aggStatus = AudioHardwareCreateAggregateDevice(aggDesc as CFDictionary, &aggID)
        guard aggStatus == noErr && aggID != kAudioObjectUnknown else {
            emitJSON(["type": "warning", "code": "aggregate_failed", "message": "Failed to create CoreAudio aggregate device (\(aggStatus))"])
            cleanupSystemAudio()
            return false
        }
        self.aggregateDeviceID = aggID

        let ioQueue = DispatchQueue(label: "com.oatmeal.tap.io", qos: .userInteractive)
        var procID: AudioDeviceIOProcID? = nil
        let procStatus = AudioDeviceCreateIOProcIDWithBlock(&procID, aggID, ioQueue) { [weak self] _, inInputData, _, _, _ in
            guard let self = self else { return }
            self.handleSystemAudioBuffer(inInputData)
        }
        guard procStatus == noErr, let validProcID = procID else {
            emitJSON(["type": "warning", "code": "ioproc_failed", "message": "Failed to create CoreAudio IOProc (\(procStatus))"])
            cleanupSystemAudio()
            return false
        }
        self.ioProcID = validProcID

        let startStatus = AudioDeviceStart(aggID, validProcID)
        guard startStatus == noErr else {
            emitJSON(["type": "warning", "code": "device_start_failed", "message": "Failed to start CoreAudio tap device (\(startStatus))"])
            cleanupSystemAudio()
            return false
        }

        return true
    }

    private func handleSystemAudioBuffer(_ inputListPtr: UnsafePointer<AudioBufferList>) {
        guard let inFormat = self.systemInputFormat,
              let outFormat = self.systemOutputFormat,
              let converter = self.systemConverter else { return }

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

        systemWriteQueue.async { [weak self] in
            guard let self = self, !self.isStopping else { return }
            try? self.systemFile?.write(from: outPCM)
        }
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

        // Stop mic
        if let engine = micEngine {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
            micEngine = nil
        }

        // Stop system audio tap
        cleanupSystemAudio()

        // Flush pending write queues
        systemWriteQueue.sync {}
        micWriteQueue.sync {}

        self.systemFile = nil
        self.micFile = nil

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
        if let outFile = try? AVAudioFile(forWriting: mixedURL, settings: outSettings, commonFormat: .pcmFormatFloat32, interleaved: false),
           let outFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 2, interleaved: false) {

            let chunk = 16384
            let sysBuf = sysFile.flatMap { AVAudioPCMBuffer(pcmFormat: $0.processingFormat, frameCapacity: AVAudioFrameCount(chunk)) }
            let micBuf = micFile.flatMap { AVAudioPCMBuffer(pcmFormat: $0.processingFormat, frameCapacity: AVAudioFrameCount(chunk)) }
            let outBuf = AVAudioPCMBuffer(pcmFormat: outFormat, frameCapacity: AVAudioFrameCount(chunk))

            var written: Int64 = 0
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
                    try? outFile.write(from: dst)
                }
                written += Int64(frameCount)
            }
            hasMixed = written > 0
        }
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
    guard recorder.start() else {
        exit(1)
    }

    // Handle SIGTERM / SIGINT cleanly
    signal(SIGTERM, SIG_IGN)
    signal(SIGINT, SIG_IGN)

    let stopAndExit = {
        recorder.stopAndFinalize()
        exit(0)
    }

    let termSource = DispatchSource.makeSignalSource(signal: SIGTERM, queue: DispatchQueue.global())
    termSource.setEventHandler(handler: stopAndExit)
    termSource.resume()

    let intSource = DispatchSource.makeSignalSource(signal: SIGINT, queue: DispatchQueue.global())
    intSource.setEventHandler(handler: stopAndExit)
    intSource.resume()

    // Also listen for "stop\n" on stdin so Electron can trigger graceful finalization cross-platform style
    DispatchQueue.global().async {
        while let line = readLine() {
            if line.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "stop" {
                stopAndExit()
            }
        }
        // stdin EOF (parent closed pipe)
        stopAndExit()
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
