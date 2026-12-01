// Quiesco's iOS system-UI runner (Phase 6.7 batch C): a long-running UI test that serves SpringBoard's UI
// over HTTP on 127.0.0.1, so the host can see and tap what is outside the app (permission alerts, Face ID's
// retry alert, notification banners). Started by @quiesco/core (src/devices/ios-runner.ts) with
// `xcodebuild test-without-building`; the port comes from TEST_RUNNER_QUIESCO_PORT.
//   GET  /screen                 → { alerts: [{ label, id, frame, texts, buttons }], others: [{ label, id, frame }] }
//   POST /tap?x=…&y=…[&bundleId=…][&appPoints=1] → tap at a point of the screen (points), once SpringBoard and the app
//                                  bundleId (the one in front) are idle (issue #130). appPoints: the point is one of
//                                  that app's interface, not of /screen (they differ in landscape, see inPortrait).
//                                  When the tap has to go through an application: through that app while it shows
//                                  an alert of its own, see touchTarget (issue #128)
//   GET  /alerts?bundleId=…      → the alerts and action sheets that app shows itself (UIAlertController): { alerts: [as in /screen] };
//                                  a button has `cancel: true` when it is the alert's cancel button
//   POST /notificationCenter[?bundleId=…] → swipe the Notification Center down from the top edge
//   GET  /navigationBar?bundleId=… → the app's navigation bars: { bars: [{ frame, buttons: [{ label, id, frame, hittable }] }] }
//   POST /edgeSwipeBack[?bundleId=…] → drag from the left edge of the screen (the interactive pop gesture)
//   GET  /elements?bundleId=…    → the UIKit elements of an app (the app under test, Safari, SafariViewService), from
//                                  one snapshot: { state, elements: [{ type, label, id, value, frame, enabled, selected }] }
//   GET  /appState?bundleId=…   → { state } (XCUIApplication.State) without reading the app's UI
//   POST /typeText?bundleId=…&text=…[&settle=1] → type into the focused field of that app with its keyboard (409
//                                  without one); settle: with an alert up, then wait a moment for a keyboard that slid away to be back
//   POST /open?bundleId=…&url=…  → open a link in that app (XCUIApplication.open: no "Open in …?" confirmation)
//   POST /quit                   → end the test
import Network
import XCTest

final class SystemUIServer: XCTestCase {
  private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
  private var done = false

  func testServe() throws {
    let port = UInt16(ProcessInfo.processInfo.environment["QUIESCO_PORT"] ?? "") ?? 8222
    let params = NWParameters.tcp
    params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port)!)
    let listener = try NWListener(using: params)
    listener.newConnectionHandler = { [weak self] c in
      c.start(queue: .main)
      self?.receive(c)
    }
    listener.start(queue: .main)
    while !done {
      RunLoop.current.run(until: Date().addingTimeInterval(0.05))
    }
    listener.cancel()
  }

  private func receive(_ c: NWConnection) {
    c.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, _, _ in
      guard let self, let data, let req = String(data: data, encoding: .utf8) else {
        c.cancel()
        return
      }
      let line = req.split(separator: "\r\n").first.map(String.init) ?? ""
      let parts = line.split(separator: " ")
      let (status, body) = self.handle(parts.count > 1 ? String(parts[1]) : "/")
      let json = (try? JSONSerialization.data(withJSONObject: body)) ?? Data("{}".utf8)
      let head = "HTTP/1.1 \(status)\r\nContent-Type: application/json\r\nContent-Length: \(json.count)\r\nConnection: close\r\n\r\n"
      c.send(content: Data(head.utf8) + json, completion: .contentProcessed { _ in c.cancel() })
    }
  }

  private func handle(_ path: String) -> (String, Any) {
    let comps = URLComponents(string: "http://x\(path)")
    let q = Dictionary((comps?.queryItems ?? []).map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { a, _ in a })
    switch comps?.path ?? "" {
    case "/screen":
      return ("200 OK", screen())
    case "/tap":
      guard let x = Double(q["x"] ?? ""), let y = Double(q["y"] ?? "") else { return ("400 Bad Request", ["error": "x and y"]) }
      if synthesizeTap(CGPoint(x: x, y: y), frontApp: q["bundleId"], appPoints: q["appPoints"] == "1") { return ("200 OK", ["ok": true, "synthesized": true]) }
      let target = touchTarget(q)
      target.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: x, dy: y)).tap()
      return ("200 OK", ["ok": true])
    case "/alerts":
      guard let id = q["bundleId"], !id.isEmpty else { return ("400 Bad Request", ["error": "bundleId"]) }
      let app = XCUIApplication(bundleIdentifier: id)
      guard app.state == .runningForeground else { return ("200 OK", ["alerts": []]) }
      // An alert that goes away between the query and its snapshot is left out.
      // The cancel button (UIAlertAction.Style.cancel) by the attribute XCTest itself goes by when it resolves
      // an interrupting alert; the snapshot does not carry it.
      let isCancel = NSPredicate(format: "userTestingAttributes CONTAINS %@", "cancel-button")
      // Action sheets too (the same UIAlertController): they cover the app just as well.
      let alerts = (app.alerts.allElementsBoundByIndex + app.sheets.allElementsBoundByIndex).compactMap { a -> [String: Any]? in
        guard let snap = try? a.snapshot() else { return nil }
        let button = a.buttons.matching(isCancel).firstMatch
        return alert(snap, cancel: button.exists ? button.frame : nil)
      }
      return ("200 OK", ["alerts": alerts])
    case "/notificationCenter":
      let target = touchTarget(q)
      let top = target.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.0))
      top.press(forDuration: 0.05, thenDragTo: target.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.7)))
      return ("200 OK", ["ok": true])
    case "/navigationBar":
      guard let id = q["bundleId"], !id.isEmpty else { return ("400 Bad Request", ["error": "bundleId"]) }
      let app = XCUIApplication(bundleIdentifier: id)
      var bars: [[String: Any]] = []
      for bar in app.navigationBars.allElementsBoundByIndex where bar.exists && bar.isHittable {
        let buttons = bar.buttons.allElementsBoundByIndex.map { b -> [String: Any] in
          ["label": b.label, "id": b.identifier, "frame": frame(b), "hittable": b.isHittable]
        }
        bars.append(["frame": frame(bar), "buttons": buttons])
      }
      return ("200 OK", ["bars": bars])
    case "/edgeSwipeBack":
      let target = touchTarget(q)
      let start = target.coordinate(withNormalizedOffset: CGVector(dx: 0.0, dy: 0.5))
      start.press(forDuration: 0.05, thenDragTo: target.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5)))
      return ("200 OK", ["ok": true])
    case "/elements":
      guard let id = q["bundleId"], !id.isEmpty else { return ("400 Bad Request", ["error": "bundleId"]) }
      let app = XCUIApplication(bundleIdentifier: id)
      guard app.state != .notRunning, let root = try? app.snapshot() else { return ("200 OK", ["state": app.state.rawValue, "elements": []]) }
      // One snapshot of the whole tree: querying elements one by one takes seconds each.
      var out: [[String: Any]] = []
      func walk(_ e: XCUIElementSnapshot) {
        let value = (e.value as? String) ?? ""
        if !(e.label.isEmpty && e.identifier.isEmpty && value.isEmpty) {
          let f = e.frame
          out.append(["type": e.elementType.rawValue, "label": e.label, "id": e.identifier, "value": value, "frame": [f.minX, f.minY, f.width, f.height].map { Double($0) }, "enabled": e.isEnabled, "selected": e.isSelected])
        }
        for c in e.children { walk(c) }
      }
      walk(root)
      if out.count <= 1 {
        // The snapshot can stop at the application (a React Native Modal shown a second time): query the
        // element types system.* uses one by one then (slower, but they are there).
        for type in [XCUIElement.ElementType.textField, .secureTextField, .searchField, .textView, .button, .staticText, .key, .cell] {
          for e in app.descendants(matching: type).allElementsBoundByIndex where e.exists {
            let f = e.frame
            out.append(["type": type.rawValue, "label": e.label, "id": e.identifier, "value": (e.value as? String) ?? "", "frame": [f.minX, f.minY, f.width, f.height].map { Double($0) }])
          }
        }
      }
      return ("200 OK", ["state": app.state.rawValue, "elements": out])
    case "/appState":
      guard let id = q["bundleId"], !id.isEmpty else { return ("400 Bad Request", ["error": "bundleId"]) }
      return ("200 OK", ["state": XCUIApplication(bundleIdentifier: id).state.rawValue])
    case "/typeText":
      guard let id = q["bundleId"], !id.isEmpty, let text = q["text"] else { return ("400 Bad Request", ["error": "bundleId and text"]) }
      let app = XCUIApplication(bundleIdentifier: id)
      // typeText without a focused field records a test failure (the runner would stop): check first.
      guard keyboardShown(app) else { return ("409 Conflict", ["error": "no keyboard: the field did not take the focus"]) }
      app.typeText(text)
      if q["settle"] == "1" && app.alerts.firstMatch.exists {
        // On the simulator the software keyboard can slide away as the keys arrive and come back about half a
        // second later. An alert with a text field moves with it both times, and a tap on one of its buttons
        // in between misses (issue #128). Wait until the keyboard is back on screen, for a moment at most: a
        // field that gave up the focus leaves it away. Only for an alert: the app's page does not move.
        let until = Date().addingTimeInterval(1.5)
        while Date() < until {
          let keyboard = app.keyboards.firstMatch
          if keyboard.exists && keyboard.frame.minY < app.frame.maxY - 1 { break }
          Thread.sleep(forTimeInterval: 0.1)
        }
      }
      return ("200 OK", ["ok": true])
    case "/open":
      guard let id = q["bundleId"], !id.isEmpty, let link = q["url"], let url = URL(string: link) else { return ("400 Bad Request", ["error": "bundleId and url"]) }
      // As another app opening the link would: the system brings the app to the front with it, without
      // SpringBoard's confirmation that `simctl openurl` gets (iOS 16.4+).
      let app = XCUIApplication(bundleIdentifier: id)
      app.open(url)
      return ("200 OK", ["state": app.state.rawValue])
    case "/quit":
      done = true
      return ("200 OK", ["ok": true])
    default:
      return ("404 Not Found", ["error": "unknown \(path)"])
    }
  }

  /**
   * A tap as a bare touch event, not through an application (issue #128): XCTest then resolves no
   * "interruption" first, whatever alert or banner is up. XCTest's event synthesizer is not public API
   * (WebDriverAgent taps with it): every class and selector is looked up, and false (the caller then taps
   * through an application) when one is missing, the device or the app in front is not in portrait (the
   * points would need converting, see inPortrait) or the event is not delivered.
   *
   * A bare event is sent at once, where a tap through an application first waits for that application to be
   * idle. So SpringBoard and the app in front (`frontApp`) are waited for here: see waitForIdle.
   */
  private func synthesizeTap(_ point: CGPoint, frontApp: String?, appPoints: Bool) -> Bool {
    guard XCUIDevice.shared.orientation == .portrait || XCUIDevice.shared.orientation == .unknown || XCUIDevice.shared.orientation == .faceUp else { return false }
    // The device's orientation stays as it was when only the app's window scene is rotated (setOrientation).
    if appPoints, let id = frontApp, !id.isEmpty, !inPortrait(XCUIApplication(bundleIdentifier: id)) { return false }
    let initPath = NSSelectorFromString("initForTouchAtPoint:offset:")
    let liftUp = NSSelectorFromString("liftUpAtOffset:")
    let initRecord = NSSelectorFromString("initWithName:interfaceOrientation:")
    let addPath = NSSelectorFromString("addPointerEventPath:")
    let synthesize = NSSelectorFromString("synthesizeEvent:completion:")
    guard let pathClass = NSClassFromString("XCPointerEventPath") as? NSObject.Type,
      let recordClass = NSClassFromString("XCSynthesizedEventRecord") as? NSObject.Type,
      pathClass.instancesRespond(to: initPath), pathClass.instancesRespond(to: liftUp),
      recordClass.instancesRespond(to: initRecord), recordClass.instancesRespond(to: addPath),
      let initPathImp = class_getMethodImplementation(pathClass, initPath),
      let liftUpImp = class_getMethodImplementation(pathClass, liftUp),
      let initRecordImp = class_getMethodImplementation(recordClass, initRecord),
      XCUIDevice.shared.responds(to: NSSelectorFromString("eventSynthesizer")),
      let synthesizer = XCUIDevice.shared.value(forKey: "eventSynthesizer") as? NSObject,
      synthesizer.responds(to: synthesize),
      let synthesizeImp = synthesizer.method(for: synthesize)
    else { return false }
    typealias InitPath = @convention(c) (AnyObject, Selector, CGPoint, Double) -> Unmanaged<AnyObject>
    typealias LiftUp = @convention(c) (AnyObject, Selector, Double) -> Void
    typealias InitRecord = @convention(c) (AnyObject, Selector, NSString, Int) -> Unmanaged<AnyObject>
    typealias Synthesize = @convention(c) (AnyObject, Selector, AnyObject, @escaping @convention(block) (Bool, NSError?) -> Void) -> Unmanaged<AnyObject>?
    guard let pathAlloc = (pathClass as AnyObject).perform(NSSelectorFromString("alloc"))?.takeUnretainedValue(),
      let recordAlloc = (recordClass as AnyObject).perform(NSSelectorFromString("alloc"))?.takeUnretainedValue()
    else { return false }
    waitForIdle(springboard)
    if let id = frontApp, !id.isEmpty { waitForIdle(XCUIApplication(bundleIdentifier: id)) }
    let path = unsafeBitCast(initPathImp, to: InitPath.self)(pathAlloc, initPath, point, 0).takeUnretainedValue()
    unsafeBitCast(liftUpImp, to: LiftUp.self)(path, liftUp, 0.05)
    let record = unsafeBitCast(initRecordImp, to: InitRecord.self)(recordAlloc, initRecord, "tap", UIInterfaceOrientation.portrait.rawValue).takeUnretainedValue()
    _ = record.perform(addPath, with: path)
    // The completion comes on another queue.
    final class Outcome { var finished = false; var delivered = false }
    let outcome = Outcome()
    let done: @convention(block) (Bool, NSError?) -> Void = { ok, _ in
      outcome.delivered = ok
      outcome.finished = true
    }
    _ = unsafeBitCast(synthesizeImp, to: Synthesize.self)(synthesizer, synthesize, record, done)
    let until = Date().addingTimeInterval(5)
    while !outcome.finished && Date() < until { Thread.sleep(forTimeInterval: 0.005) }
    return outcome.finished && outcome.delivered
  }

  /**
   * Whether an application in front lays its interface out in portrait. A bare event is sent in portrait
   * points; an app in landscape reports its elements in landscape points (874×402 on an iPhone 17), where a
   * button at x 511 is off the portrait screen and the tap did nothing. Such a point (`appPoints`) is tapped
   * through an application then. SpringBoard's elements (/screen) stay in portrait points: its permission
   * alert over an app in landscape is hit by the bare event, and missed through SpringBoard. Not public
   * API: an application that does not say counts as in portrait.
   */
  private func inPortrait(_ app: XCUIApplication) -> Bool {
    guard app.state == .runningForeground, app.responds(to: NSSelectorFromString("interfaceOrientation")),
      let orientation = app.value(forKey: "interfaceOrientation") as? Int
    else { return true }
    return orientation == UIInterfaceOrientation.portrait.rawValue || orientation == UIInterfaceOrientation.unknown.rawValue
  }

  /**
   * Whether that app shows a keyboard, waiting up to 5 s for one. Asked every 0.1 s: waitForExistence makes
   * its first check a second after the call, also with the keyboard up, which was a second per typeText
   * request (and system.type makes one per character in a React Native field).
   */
  private func keyboardShown(_ app: XCUIApplication) -> Bool {
    let until = Date().addingTimeInterval(5)
    while true {
      if app.keyboards.firstMatch.exists { return true }
      if Date() >= until { return false }
      Thread.sleep(forTimeInterval: 0.1)
    }
  }

  /**
   * Wait until an application in front is idle, as XCTest does before a touch it sends through one: its main
   * run loop idle and its animations finished (issue #130). UIKit drops a touch that arrives while an alert
   * or a sheet is still being presented: a tap on the confirmation of ASWebAuthenticationSession right after
   * it came up did nothing in 3 of 6 runs. About 1 ms for an idle application; an animation that repeats for
   * ever does not hold it up. Not public API: without the selector the tap is sent at once.
   */
  private func waitForIdle(_ app: XCUIApplication) {
    let wait = NSSelectorFromString("_waitForQuiescence")
    guard app.responds(to: wait), app.state == .runningForeground else { return }
    _ = app.perform(wait)
  }

  /**
   * The application a touch is sent through (issue #128). XCTest resolves an alert that is not the touched
   * application's own as an interruption before the touch: through SpringBoard, it presses the cancel button
   * of an alert of the app in front; through the app, it answers SpringBoard's permission alert. So: through
   * the app `bundleId` (the one in front) while that app shows an alert and SpringBoard does not, else
   * through SpringBoard.
   */
  private func touchTarget(_ q: [String: String]) -> XCUIApplication {
    guard let id = q["bundleId"], !id.isEmpty else { return springboard }
    let app = XCUIApplication(bundleIdentifier: id)
    guard app.state == .runningForeground, app.alerts.firstMatch.exists, !springboard.alerts.firstMatch.exists else { return springboard }
    return app
  }

  private func frame(_ e: XCUIElement) -> [Double] {
    let f = e.frame
    return [f.minX, f.minY, f.width, f.height].map { Double($0) }
  }

  private func rect(_ f: CGRect) -> [Double] { [f.minX, f.minY, f.width, f.height].map { Double($0) } }

  private func descendants(_ e: XCUIElementSnapshot, _ type: XCUIElement.ElementType) -> [XCUIElementSnapshot] {
    e.children.flatMap { c in (c.elementType == type ? [c] : []) + descendants(c, type) }
  }

  /** `cancel`: the frame of the alert's cancel button, when it has one. */
  private func alert(_ e: XCUIElementSnapshot, cancel: CGRect? = nil) -> [String: Any] {
    let texts = descendants(e, .staticText).map { ["label": $0.label, "frame": rect($0.frame)] as [String: Any] }
    let buttons = descendants(e, .button).map { b -> [String: Any] in
      ["label": b.label, "id": b.identifier, "frame": rect(b.frame), "cancel": cancel.map { $0.equalTo(b.frame) } ?? false]
    }
    return ["label": e.label, "id": e.identifier, "frame": rect(e.frame), "texts": texts, "buttons": buttons]
  }

  /**
   * SpringBoard's alerts and its other labelled buttons (banners, Notification Center cells), from one
   * snapshot (issue #65): reading the elements one by one by index fails, and ends this test, when the list
   * changes in between (a notification stack expanding). The snapshot has no `isHittable`: a button counts
   * when its frame is on screen.
   */
  private func screen() -> [String: Any] {
    guard let root = try? springboard.snapshot() else { return ["alerts": [], "others": []] }
    let screenFrame = root.frame
    func onScreen(_ f: CGRect) -> Bool { f.width > 0 && f.height > 0 && (screenFrame.isEmpty || screenFrame.intersects(f)) }
    var alerts: [[String: Any]] = []
    var others: [[String: Any]] = []
    func walk(_ e: XCUIElementSnapshot) {
      if e.elementType == .alert {
        alerts.append(alert(e))
        return
      }
      if e.elementType == .button && !e.label.isEmpty && onScreen(e.frame) {
        others.append(["label": e.label, "id": e.identifier, "frame": rect(e.frame)])
      }
      for c in e.children { walk(c) }
    }
    walk(root)
    return ["alerts": alerts, "others": others]
  }
}
