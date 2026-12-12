import AVFoundation
import Flutter
import Speech
import UIKit
import UserNotifications

@main
@objc class AppDelegate: FlutterAppDelegate {
  private var speechBridge: SpeechBridge?

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    GeneratedPluginRegistrant.register(with: self)

    // Local notifications (flutter_local_notifications) and FCM both need
    // the app to be the notification-centre delegate to show banners and
    // receive taps.
    UNUserNotificationCenter.current().delegate = self

    if let registrar = self.registrar(forPlugin: "VocleSpeechBridge") {
      speechBridge = SpeechBridge(messenger: registrar.messenger())
    }
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }
}

/// iOS side of the app's `vocle/speech` channel — the same contract as
/// android/.../SpeechBridge.kt (see lib/core/speech/speech_service.dart):
///
/// methods  micPermission, openAppSettings, capabilities, transcribeFile,
///          startListening, stopListening, cancelListening, speak, stopSpeaking
/// events   {type: partial|final|level|error, text, alternatives, confidence,
///           engine, level, code}
///
/// Apple's Speech framework does the recognition: on the phone when the
/// language supports it (iOS 13+), otherwise Apple's service. Nothing is sent
/// to Vocle's server. Names of colleagues are passed as contextual strings.
final class SpeechBridge: NSObject, FlutterStreamHandler, AVSpeechSynthesizerDelegate {
  private let channel: FlutterMethodChannel
  private let events: FlutterEventChannel
  private var sink: FlutterEventSink?

  private let audioEngine = AVAudioEngine()
  private var recognizer: SFSpeechRecognizer?
  private var request: SFSpeechAudioBufferRecognitionRequest?
  private var task: SFSpeechRecognitionTask?
  private var lastText = ""
  private var finished = false
  private var silenceTimer: Timer?

  private let synthesizer = AVSpeechSynthesizer()

  init(messenger: FlutterBinaryMessenger) {
    channel = FlutterMethodChannel(name: "vocle/speech", binaryMessenger: messenger)
    events = FlutterEventChannel(name: "vocle/speech/events", binaryMessenger: messenger)
    super.init()
    channel.setMethodCallHandler { [weak self] call, result in self?.handle(call, result) }
    events.setStreamHandler(self)
    synthesizer.delegate = self
  }

  // MARK: FlutterStreamHandler

  func onListen(withArguments arguments: Any?, eventSink: @escaping FlutterEventSink) -> FlutterError? {
    sink = eventSink
    return nil
  }

  func onCancel(withArguments arguments: Any?) -> FlutterError? {
    sink = nil
    return nil
  }

  private func emit(_ event: [String: Any]) {
    DispatchQueue.main.async { self.sink?(event) }
  }

  // MARK: Methods

  private func handle(_ call: FlutterMethodCall, _ result: @escaping FlutterResult) {
    let args = call.arguments as? [String: Any] ?? [:]
    switch call.method {
    case "micPermission":
      micPermission(request: args["request"] as? Bool ?? true, result)
    case "openAppSettings":
      if let url = URL(string: UIApplication.openSettingsURLString) {
        UIApplication.shared.open(url)
      }
      result(nil)
    case "capabilities":
      let r = SFSpeechRecognizer(locale: Locale(identifier: "en-IN")) ?? SFSpeechRecognizer()
      result([
        "available": r?.isAvailable ?? false,
        "onDevice": r?.supportsOnDeviceRecognition ?? false,
        "fileInput": r != nil,
        "tts": true,
      ])
    case "transcribeFile":
      guard let path = args["path"] as? String else { result(nil); return }
      transcribeFile(path: path, language: args["language"] as? String ?? "en-IN", result)
    case "startListening":
      startListening(language: args["language"] as? String ?? "en-IN",
                     hints: args["hints"] as? [String] ?? [], result)
    case "stopListening":
      request?.endAudio()
      stopAudio()
      result(nil)
    case "cancelListening":
      finished = true
      task?.cancel()
      stopAudio()
      result(nil)
    case "speak":
      speak(args["text"] as? String ?? "", language: args["language"] as? String ?? "en-IN")
      result(nil)
    case "stopSpeaking":
      synthesizer.stopSpeaking(at: .immediate)
      result(nil)
    default:
      result(FlutterMethodNotImplemented)
    }
  }

  private func micPermission(request: Bool, _ result: @escaping FlutterResult) {
    let session = AVAudioSession.sharedInstance()
    switch session.recordPermission {
    case .granted:
      result("granted")
    case .denied:
      result("blocked") // iOS never asks twice: only Settings can change it
    case .undetermined:
      guard request else { result("denied"); return }
      session.requestRecordPermission { granted in
        DispatchQueue.main.async { result(granted ? "granted" : "blocked") }
      }
    @unknown default:
      result("denied")
    }
  }

  /// Speech recognition needs its own permission on iOS (in addition to the
  /// microphone).
  private func withSpeechAuthorization(_ body: @escaping (Bool) -> Void) {
    switch SFSpeechRecognizer.authorizationStatus() {
    case .authorized: body(true)
    case .notDetermined:
      SFSpeechRecognizer.requestAuthorization { status in
        DispatchQueue.main.async { body(status == .authorized) }
      }
    default: body(false)
    }
  }

  private func makeRecognizer(_ language: String) -> SFSpeechRecognizer? {
    SFSpeechRecognizer(locale: Locale(identifier: language))
      ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US"))
  }

  private func transcribeFile(path: String, language: String, _ result: @escaping FlutterResult) {
    withSpeechAuthorization { ok in
      guard ok, let recognizer = self.makeRecognizer(language), recognizer.isAvailable else {
        result(nil); return
      }
      let req = SFSpeechURLRecognitionRequest(url: URL(fileURLWithPath: path))
      req.shouldReportPartialResults = false
      if recognizer.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
      var answered = false
      recognizer.recognitionTask(with: req) { res, error in
        if answered { return }
        if let res = res, res.isFinal {
          answered = true
          DispatchQueue.main.async { result(res.bestTranscription.formattedString) }
        } else if error != nil {
          answered = true
          DispatchQueue.main.async { result(nil) }
        }
      }
    }
  }

  private func startListening(language: String, hints: [String], _ result: @escaping FlutterResult) {
    if audioEngine.isRunning {
      result(FlutterError(code: "busy", message: "Already listening", details: nil))
      return
    }
    withSpeechAuthorization { ok in
      guard ok else {
        self.emit(["type": "error", "code": "no_permission", "text": "Speech recognition is not allowed. Turn it on in Settings."])
        result(nil); return
      }
      guard let recognizer = self.makeRecognizer(language), recognizer.isAvailable else {
        self.emit(["type": "error", "code": "unavailable", "text": "Speech recognition is unavailable right now."])
        result(nil); return
      }
      do {
        try self.beginAudio(recognizer: recognizer, hints: hints)
        result(nil)
      } catch {
        self.stopAudio()
        self.emit(["type": "error", "code": "error", "text": error.localizedDescription])
        result(nil)
      }
    }
  }

  private func beginAudio(recognizer: SFSpeechRecognizer, hints: [String]) throws {
    task?.cancel()
    task = nil
    finished = false
    lastText = ""
    self.recognizer = recognizer

    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.playAndRecord, mode: .measurement, options: [.duckOthers, .defaultToSpeaker, .allowBluetooth])
    try session.setActive(true, options: .notifyOthersOnDeactivation)

    let req = SFSpeechAudioBufferRecognitionRequest()
    req.shouldReportPartialResults = true
    req.contextualStrings = Array(hints.prefix(100))
    if recognizer.supportsOnDeviceRecognition { req.requiresOnDeviceRecognition = true }
    request = req
    let engineName = req.requiresOnDeviceRecognition ? "on_device" : "online"

    let input = audioEngine.inputNode
    let format = input.outputFormat(forBus: 0)
    input.removeTap(onBus: 0)
    input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
      self?.request?.append(buffer)
      self?.emitLevel(buffer)
    }
    audioEngine.prepare()
    try audioEngine.start()

    task = recognizer.recognitionTask(with: req) { [weak self] res, error in
      guard let self = self, !self.finished else { return }
      if let res = res {
        let text = res.bestTranscription.formattedString
        self.lastText = text
        if res.isFinal {
          self.finished = true
          let alternatives = res.transcriptions.dropFirst().map { $0.formattedString }
          let segments = res.bestTranscription.segments
          let confidence = segments.isEmpty ? 0 : segments.map { Double($0.confidence) }.reduce(0, +) / Double(segments.count)
          var event: [String: Any] = ["type": "final", "text": text, "alternatives": Array(alternatives), "engine": engineName]
          if confidence > 0 { event["confidence"] = confidence }
          self.emit(event)
          self.stopAudio()
        } else {
          self.emit(["type": "partial", "text": text])
          self.restartSilenceTimer()
        }
      } else if let error = error {
        self.finished = true
        self.stopAudio()
        if !self.lastText.isEmpty {
          self.emit(["type": "final", "text": self.lastText, "alternatives": [String](), "engine": engineName])
        } else {
          self.emit(["type": "error", "code": "no_match", "text": error.localizedDescription])
        }
      }
    }
    restartSilenceTimer(seconds: 6)
  }

  /// Ends the utterance after a pause, like Android's recogniser does.
  private func restartSilenceTimer(seconds: TimeInterval = 1.8) {
    DispatchQueue.main.async {
      self.silenceTimer?.invalidate()
      self.silenceTimer = Timer.scheduledTimer(withTimeInterval: seconds, repeats: false) { [weak self] _ in
        self?.request?.endAudio()
      }
    }
  }

  private func emitLevel(_ buffer: AVAudioPCMBuffer) {
    guard let data = buffer.floatChannelData?[0] else { return }
    let n = Int(buffer.frameLength)
    if n == 0 { return }
    var sum: Float = 0
    for i in 0..<n { sum += data[i] * data[i] }
    let rms = sqrt(sum / Float(n))
    let db = 20 * log10(max(rms, 0.000_01))
    let level = max(0, min(1, (db + 50) / 50))
    emit(["type": "level", "level": Double(level)])
  }

  private func stopAudio() {
    DispatchQueue.main.async { self.silenceTimer?.invalidate() }
    if audioEngine.isRunning {
      audioEngine.stop()
      audioEngine.inputNode.removeTap(onBus: 0)
    }
    request = nil
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }

  private func speak(_ text: String, language: String) {
    guard !text.isEmpty else { return }
    let session = AVAudioSession.sharedInstance()
    try? session.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
    try? session.setActive(true)
    let utterance = AVSpeechUtterance(string: text)
    utterance.voice = AVSpeechSynthesisVoice(language: language) ?? AVSpeechSynthesisVoice(language: "en-US")
    synthesizer.stopSpeaking(at: .immediate)
    synthesizer.speak(utterance)
  }

  func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
  }
}
