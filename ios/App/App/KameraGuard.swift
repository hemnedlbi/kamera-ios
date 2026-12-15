/*
 کامێرا — ئاگادارکردنەوەی ناوخۆیی (native)
 Design & Development Hemn A.Muhammad

 The web page (camera.4chra.com) draws the map and plays beeps while it is on screen.
 Everything that must keep working in the background — reading GPS, checking the
 distance to each camera, sending the notification and playing the alert sound —
 runs here in Swift, so it no longer depends on iOS keeping the WebView's JavaScript awake.

 The page is not changed: a small script injected into it reports Start / Stop and
 the settings to this class, and stops the page from sending its own notifications
 (this class sends them instead, so they never arrive twice).
*/

import UIKit
import WebKit
import Capacitor
import CoreLocation
import UserNotifications
import AVFoundation
import Network

// MARK: - Bridge view controller that wires the page to KameraGuard

class KameraBridgeViewController: CAPBridgeViewController {
    /// The page's view controller, so KameraGuard can show the driver's position when the app opens.
    static weak var current: KameraBridgeViewController?

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        Self.current = self
        guard let ucc = webView?.configuration.userContentController else { return }
        ucc.add(KameraMessageProxy(), name: "kameraGuard")
        ucc.addUserScript(WKUserScript(source: KameraGuard.hookJS, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        // extra settings (alert voice, about/share/rate) — www/kg-ui.js — and map extras
        // (two-finger turning, open on my location) — www/kg-map.js; both shared with Android
        let info = Bundle.main.infoDictionary
        let ver = "\(info?["CFBundleShortVersionString"] as? String ?? "") (\(info?["CFBundleVersion"] as? String ?? ""))"
        var app = "window.__kgApp={platform:'ios',version:'\(ver)',ios:\(ProcessInfo.processInfo.operatingSystemVersion.majorVersion)"
        if let c = KameraGuard.shared.lastKnown {     // the map opens where the phone is, not in Erbil
            app += String(format: ",last:[%.6f,%.6f]", c.latitude, c.longitude)
        }
        ucc.addUserScript(WKUserScript(source: app + "};", injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        for name in ["kg-ui", "kg-map"] {           // separate scripts: an error in one never stops the other
            if let url = Bundle.main.url(forResource: name, withExtension: "js", subdirectory: "public"),
               let src = try? String(contentsOf: url, encoding: .utf8) {
                ucc.addUserScript(WKUserScript(source: src, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
            }
        }
    }

    /// The speed number on the map shows the phone's own GPS speed at once (kg-map.js); the page's
    /// own reading is a little behind, and starts again from nothing after the app was in the background.
    func showSpeed(_ kmh: Double) {
        webView?.evaluateJavaScript(String(format: "window.__kgSpeed && window.__kgSpeed(%.1f);", kmh), completionHandler: nil)
    }

    /// Internet came back: the page downloads the newest camera lists too (app.js).
    func refreshPage() {
        webView?.evaluateJavaScript("window.__kcRefresh && window.__kcRefresh();", completionHandler: nil)
    }

    /// A short message at the bottom of the page (kg-ui.js).
    func showToast(_ text: String) {
        guard let data = try? JSONSerialization.data(withJSONObject: [text]),
              let arr = String(data: data, encoding: .utf8) else { return }
        webView?.evaluateJavaScript("window.__kgToast && window.__kgToast(\(arr)[0]);", completionHandler: nil)
    }

    /// The app came back to the screen: move the map to the driver and follow again (kg-map.js).
    func focusMap(_ c: CLLocationCoordinate2D?) {
        let args = c.map { String(format: "%.6f,%.6f", $0.latitude, $0.longitude) } ?? ""
        webView?.evaluateJavaScript("window.__kgFocus && window.__kgFocus(\(args));", completionHandler: nil)
    }
}

/// Separate object so the WKUserContentController does not retain the view controller.
final class KameraMessageProxy: NSObject, WKScriptMessageHandler {
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let cmd = body["cmd"] as? String else { return }
        DispatchQueue.main.async {
            switch cmd {
            case "start": KameraGuard.shared.start(body)
            case "stop": KameraGuard.shared.stop()
            case "settings": KameraGuard.shared.apply(body)
            case "voice": if let v = body["voice"] as? String, ["voice", "female", "beep"].contains(v) { KameraGuard.shared.setVoiceMode(v) }
            case "preview": KameraGuard.shared.preview(body["voice"] as? String)
            case "share": KameraApp.share()
            case "rate": KameraApp.rate()
            case "shortcuts":   // the "open TCK when driving" guide (kg-ui.js)
                // iOS 27: automations are part of a shortcut, so open a new shortcut;
                // older iOS: open a new automation in the Automation tab
                let major = ProcessInfo.processInfo.operatingSystemVersion.majorVersion
                let link = major >= 27 ? "shortcuts://create-shortcut" : "shortcuts://create-automation"
                if let url = URL(string: link) {
                    UIApplication.shared.open(url) { ok in
                        if !ok, let app = URL(string: "shortcuts://") { UIApplication.shared.open(app) }
                    }
                }
            case "copy":        // copy button in the guide
                if let t = body["text"] as? String { UIPasteboard.general.string = t }
            case "hud":         // windshield HUD screen (kg-ui.js) opened or closed
                KameraGuard.shared.setHud((body["on"] as? Bool) ?? false)
            default: break
            }
        }
    }
}

// MARK: - Native camera alerts

final class KameraGuard: NSObject, CLLocationManagerDelegate, AVAudioPlayerDelegate {
    static let shared = KameraGuard()
    private static let site = "https://camera.4chra.com"
    private static let armKmh = 40.0
    private static let armKmhRelaunch = 25.0   // after a background relaunch the car is already moving

    struct Cam { let id: String; let lat: Double; let lon: Double; let speed: Int? }
    final class Rec { var stage = 0; var passed = false; var urgentSent = false }
    final class Zone {
        let limit: Int; let t0: Date; var dist = 0.0; var last: (Double, Double); var warnedAt = Date.distantPast
        init(limit: Int, t0: Date, last: (Double, Double)) { self.limit = limit; self.t0 = t0; self.last = last }
    }

    private let lm = CLLocationManager()
    private var running = false
    private var armed = false
    private var cams: [Cam] = []        // official list + approved community cameras
    private var userCams: [Cam] = []    // cameras the user added on this phone
    private var alertDist = 500.0
    private var margin = 5.0
    private var soundOn = true

    // per-drive state
    private var prev: (lat: Double, lon: Double, t: Date)?
    private var heading: Double?
    private var kmh = 0.0
    private var alerted: [String: Rec] = [:]
    private var zone: Zone?
    private var lastPassed: Cam?
    private var lastUrgentSound = Date.distantPast
    private var player: AVAudioPlayer?

    // relaunch by iOS after the app was closed or the phone restarted
    private static let kEnabled = "kg.enabled", kSettings = "kg.settings", kUserCams = "kg.userCams"
    /// Smart GPS: while the app is not on screen and the car has stood still this long, precise GPS
    /// is switched off (no blue location pill, no battery drain). A 150 m geofence around the parked
    /// spot plus significant-change monitoring switch it back on as soon as the car moves again.
    private static let idleSleep: TimeInterval = 4 * 60
    private static let wakeRegionId = "kg.parked"
    private static let wakeRadius: CLLocationDistance = 150
    private var lastFix: CLLocation?
    /// Where the phone last stood still. Indoors GPS jumps around by tens of metres and that
    /// looked like driving, so GPS never slept: only real GPS speed or 150 m away counts as moving.
    private var restSpot: CLLocation?
    // voice alerts: "voice" = Kurdish spoken sentences, "beep" = the old tones.
    // Chosen in the page settings or in iPhone Settings → TCK (Settings.bundle, same key).
    private var voiceMode: String { UserDefaults.standard.string(forKey: Self.kVoice) ?? "voice" }
    private var resumedInBackground = false   // started by iOS, not by the page
    private var sleeping = false              // GPS paused while parked; wakes on the next significant change
    private var lastMoving = Date()
    private var bgSession: AnyObject?         // CLBackgroundActivitySession on iOS 17+
    private var startedFromCar = false        // switched on from the CarPlay screen, not the page
    private let netMonitor = NWPathMonitor()
    private var lastNetRefresh = Date.distantPast

    /// Camera geofences: iOS itself watches circles around the nearest cameras (almost no battery).
    /// Entering one wakes TCK in the background (also after a phone restart, or when iOS had
    /// closed it), GPS comes on and the normal camera alert follows. iOS allows 20 circles per
    /// app: 1 is the parked-car circle, 1 the "area" circle (leaving it means the next nearest
    /// cameras must be picked), 18 are cameras.
    private static let camRegionPrefix = "kg.cam."
    private static let areaRegionId = "kg.area"
    private static let maxCamRegions = 18
    private var fenceCenter: CLLocation?
    private var fencesDirty = true

    private override init() {
        super.init()
        lm.delegate = self
        lm.desiredAccuracy = kCLLocationAccuracyBestForNavigation
        lm.distanceFilter = 5
        lm.activityType = .automotiveNavigation
        lm.pausesLocationUpdatesAutomatically = false
        lm.allowsBackgroundLocationUpdates = true
        lm.showsBackgroundLocationIndicator = true
        cams = Self.parseCams(try? Data(contentsOf: Self.cacheURL("cams_official.json")))
             + Self.parseCams(try? Data(contentsOf: Self.cacheURL("cams_community.json")))
        installNotificationSounds()
        NotificationCenter.default.addObserver(self, selector: #selector(appDidBecomeActive),
                                               name: UIApplication.didBecomeActiveNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(appDidEnterBackground),
                                               name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(appWillResignActive),
                                               name: UIApplication.willResignActiveNotification, object: nil)
        // whenever the phone gets internet (again), the camera lists are downloaded anew
        netMonitor.pathUpdateHandler = { [weak self] path in
            guard path.status == .satisfied else { return }
            DispatchQueue.main.async { self?.networkAvailable() }
        }
        netMonitor.start(queue: DispatchQueue(label: "kg.network"))
    }

    /// Internet is there (again): update the camera lists here and on the page (at most every 2 minutes).
    private func networkAvailable() {
        guard Date().timeIntervalSince(lastNetRefresh) > 120 else { return }
        lastNetRefresh = Date()
        refreshCams()
        if UIApplication.shared.applicationState == .active {
            KameraBridgeViewController.current?.refreshPage()
        }
    }

    private static let kVoice = "kg.voice"

    // MARK: commands from the page

    func start(_ msg: [String: Any]) {
        apply(msg)
        resetDrive()
        armed = (msg["armed"] as? Bool) ?? false
        running = true
        resumedInBackground = false
        startedFromCar = false
        sleeping = false
        lastMoving = Date()
        UserDefaults.standard.set(true, forKey: Self.kEnabled)
        UserDefaults.standard.removeObject(forKey: Self.kPausedAt)
        // .carPlay: the alert banners also show on the car screen
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .carPlay]) { _, _ in }
        refreshCams()
        beginBackgroundSession()
        askAlwaysIfNeeded()
        startLocationIfAllowed()
        startSignificantChanges()
        startIdleTimer()
        lastDriving = Date()   // just pressed start (or opened the app): keep the screen on for now
        updateScreenAwake()
        KameraLive.start()   // lock screen + Dynamic Island (only possible while the app is on screen)
        KameraCar.refreshEnabled()
    }

    func stop() {
        // With auto-start on, «وەستان» only pauses until the next drive: people forget to switch
        // TCK back on. It needs "Always", because only then can iOS wake TCK for the next drive.
        if autoStartOn && isEnabled && lm.authorizationStatus == .authorizedAlways {
            pause()
            return
        }
        running = false
        resumedInBackground = false
        sleeping = false
        UserDefaults.standard.set(false, forKey: Self.kEnabled)
        UserDefaults.standard.removeObject(forKey: Self.kPausedAt)
        lm.stopUpdatingLocation()
        lm.stopMonitoringSignificantLocationChanges()
        stopWakeRegion()
        stopCamFences()
        stopIdleTimer()
        updateScreenAwake()
        endBackgroundSession()
        KameraLive.end()
        resetDrive()
        startedFromCar = false
        KameraCar.refreshEnabled()
    }

    // MARK: «وەستان» = pause until the next drive

    private static let kPausedAt = "kg.pausedAt"
    /// A wake-up this soon after «وەستان» is still the same drive, so alerts stay off.
    private static let pauseMin: TimeInterval = 30 * 60

    private var pausedAt: Double { UserDefaults.standard.double(forKey: Self.kPausedAt) }
    /// Alerts are on and not paused (the CarPlay screen shows this).
    var isActive: Bool { isEnabled && pausedAt == 0 }

    /// The page's "دەستپێکردنی خۆکار" setting (on unless the person switched it off).
    private var autoStartOn: Bool {
        guard let d = UserDefaults.standard.data(forKey: Self.kSettings),
              let s = try? JSONSerialization.jsonObject(with: d) as? [String: Any] else { return true }
        return (s["autoStart"] as? Bool) ?? true
    }

    /// GPS and alerts stop now, but the camera circles, significant changes and a circle around
    /// this spot keep watching: on the next drive (30+ minutes later) alerts switch themselves on.
    private func pause() {
        running = false
        resumedInBackground = false
        sleeping = false
        startedFromCar = false
        UserDefaults.standard.set(Date().timeIntervalSince1970, forKey: Self.kPausedAt)
        lm.stopUpdatingLocation()
        stopIdleTimer()
        updateScreenAwake()
        endBackgroundSession()
        KameraLive.end()
        resetDrive()
        startSignificantChanges()
        startWakeRegion()
        KameraCar.refreshEnabled()
        if UIApplication.shared.applicationState == .active {
            KameraBridgeViewController.current?.showToast("ئاگادارکردنەوە وەستا تا لێخوڕینی داهاتوو. کە دووبارە لێدەخوڕیت، خۆی دەست پێدەکاتەوە.")
        }
    }

    func apply(_ msg: [String: Any]) {
        if let s = msg["settings"] as? [String: Any] {
            if let v = (s["alertDist"] as? NSNumber)?.doubleValue, v > 0 { alertDist = v }
            if let v = (s["margin"] as? NSNumber)?.doubleValue, v >= 0 { margin = v }
            if let v = s["sound"] as? Bool { soundOn = v }
            if let v = s["voice"] as? String, v == "voice" || v == "beep" { setVoiceMode(v) }
            if let d = try? JSONSerialization.data(withJSONObject: s) { UserDefaults.standard.set(d, forKey: Self.kSettings) }
            fencesDirty = true       // the alert distance sets the size of the camera circles
        }
        if let u = msg["userCams"] as? [[String: Any]] {
            fencesDirty = true
            userCams = Self.parseCamList(u)
            if let d = try? JSONSerialization.data(withJSONObject: u) { UserDefaults.standard.set(d, forKey: Self.kUserCams) }
        }
    }

    /// Called by AppDelegate when iOS relaunches the app in the background for a location event
    /// (after the app was swiped away or the phone restarted). Alerts carry on without the page.
    func resumeIfEnabled() {
        guard UserDefaults.standard.bool(forKey: Self.kEnabled), !running else { return }
        if pausedAt > 0 {
            // paused with «وەستان»: wait for the next drive, not the rest of this one
            guard Date().timeIntervalSince1970 - pausedAt >= Self.pauseMin else { return }
            UserDefaults.standard.removeObject(forKey: Self.kPausedAt)
        }
        var msg: [String: Any] = [:]
        if let d = UserDefaults.standard.data(forKey: Self.kSettings),
           let s = try? JSONSerialization.jsonObject(with: d) as? [String: Any] { msg["settings"] = s }
        if let d = UserDefaults.standard.data(forKey: Self.kUserCams),
           let u = try? JSONSerialization.jsonObject(with: d) as? [[String: Any]] { msg["userCams"] = u }
        apply(msg)
        resetDrive()
        armed = false            // alerts arm at 40 km/h, as with auto-start in the page
        running = true
        resumedInBackground = true
        sleeping = false
        lastMoving = Date()
        stopWakeRegion()
        beginBackgroundSession()
        refreshCams()
        startLocationIfAllowed()
        startSignificantChanges()
        startIdleTimer()
        UserDefaults.standard.set(Date().timeIntervalSince1970, forKey: "kg.lastRelaunch")
        KameraCar.refreshEnabled()
        // TestFlight builds only: say when iOS really relaunched the app in the background
        // (checked after a few seconds, because at launch the state can read "background" even
        // when the person opened the app)
        if Self.isTestFlight {
            DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in
                guard let self, self.resumedInBackground, UIApplication.shared.applicationState == .background else { return }
                Self.postNow(id: "kg.relaunch", title: "TCK (تاقیکردنەوە)",
                             body: "ئایفۆن ئەپەکەی لە پشتەوە کردەوە — ئاگادارکردنەوەی کامێرا چالاکە.")
            }
        }
    }

    /// The driver pressed Start on the CarPlay screen: run the native engine with the last saved
    /// settings, exactly as after a background relaunch. Stop on the car screen switches it off again.
    func startFromCar() {
        UserDefaults.standard.set(true, forKey: Self.kEnabled)
        UserDefaults.standard.removeObject(forKey: Self.kPausedAt)
        resumeIfEnabled()
        startedFromCar = running
        KameraCar.refreshEnabled()
    }

    /// When the person opens the app after a background relaunch, the page takes over again
    /// (its auto-start sends "start"), so the page and the alerts never disagree.
    /// Alerts stay "on" (kEnabled) until the person presses Stop in the page.
    @objc private func appDidBecomeActive() {
        // the map goes straight to where the phone is and follows it again
        KameraBridgeViewController.current?.focusMap(lastKnown)
        updateScreenAwake()
        applyHudBrightness()
        // GPS was asleep while parked and the person opened the app: wake it at once
        if running && sleeping { wake() }
        // started from the car: keep alerts running when the phone app is opened
        guard resumedInBackground, !startedFromCar else { return }
        running = false
        resumedInBackground = false
        sleeping = false
        lm.stopUpdatingLocation()
        resetDrive()
    }

    /// Leaving the app: the parking timer starts from now, so GPS only sleeps after
    /// `idleSleep` of standing still in the background.
    @objc private func appDidEnterBackground() {
        if kmh < 10 { lastMoving = Date() }
    }

    // MARK: smart GPS (sleep while parked, wake when the car moves)

    /// When the car stands still the GPS sends no new positions (distance filter), so the
    /// parking check also runs on a timer; it keeps firing because active location updates
    /// keep the app running in the background.
    private var idleTimer: Timer?

    // MARK: screen stays on while driving with TCK open

    /// The page's web wake lock does not work inside the app on iPhone, so the screen locked while
    /// driving. Keep it on while alerts run and TCK is on screen; after 5 minutes parked it may lock again.
    private var lastDriving = Date.distantPast

    private func updateScreenAwake() {
        let active = UIApplication.shared.applicationState == .active
        let keep = active && (hudOn || (running && Date().timeIntervalSince(lastDriving) < 5 * 60))
        if UIApplication.shared.isIdleTimerDisabled != keep { UIApplication.shared.isIdleTimerDisabled = keep }
    }

    // MARK: HUD (kg-ui.js): full brightness and screen on while the windshield screen is open

    private(set) var hudOn = false
    private var brightnessBeforeHud: CGFloat?
    private var hudScreen: UIScreen? { KameraBridgeViewController.current?.view.window?.windowScene?.screen }

    func setHud(_ on: Bool) {
        hudOn = on
        applyHudBrightness()
        updateScreenAwake()
    }

    /// Full brightness only while the HUD is open and TCK is on screen; the person's own
    /// brightness comes back when the HUD closes or they leave the app.
    private func applyHudBrightness() {
        guard let screen = hudScreen else { return }
        if hudOn && UIApplication.shared.applicationState == .active {
            if brightnessBeforeHud == nil { brightnessBeforeHud = screen.brightness }
            screen.brightness = 1.0
        } else if let b = brightnessBeforeHud {
            screen.brightness = b
            brightnessBeforeHud = nil
        }
    }

    @objc private func appWillResignActive() {
        if let b = brightnessBeforeHud { hudScreen?.brightness = b; brightnessBeforeHud = nil }
    }

    private func startIdleTimer() {
        idleTimer?.invalidate()
        idleTimer = Timer.scheduledTimer(withTimeInterval: 30, repeats: true) { [weak self] _ in
            self?.updateScreenAwake()
            guard let self, self.running, !self.sleeping else { return }
            if UIApplication.shared.applicationState == .active { self.lastMoving = Date(); return }
            if let f = self.lastFix, Date().timeIntervalSince(f.timestamp) > 60 { self.kmh = 0 }
            if Date().timeIntervalSince(self.lastMoving) > Self.idleSleep { self.sleepGPS() }
        }
    }

    private func stopIdleTimer() { idleTimer?.invalidate(); idleTimer = nil }

    private func sleepGPS() {
        guard running, !sleeping else { return }
        sleeping = true
        lm.stopUpdatingLocation()
        // the blue location pill belongs to this session: end it too, or the pill stays while parked
        endBackgroundSession()
        startWakeRegion()
        startSignificantChanges()
        KameraLive.update(dist: nil, limit: nil, kmh: 0, over: false, zoneAvg: 0, zoneLimit: 0, armAt: Int(armAt))
    }

    private func wake() {
        guard running else { return }
        sleeping = false
        lastMoving = Date()
        restSpot = nil
        stopWakeRegion()
        resetDrive()
        beginBackgroundSession()
        startLocationIfAllowed()
    }

    private func startWakeRegion() {
        guard let here = lastFix?.coordinate ?? lm.location?.coordinate,
              CLLocationManager.isMonitoringAvailable(for: CLCircularRegion.self),
              lm.authorizationStatus == .authorizedAlways else { return }
        stopWakeRegion()
        let r = CLCircularRegion(center: here, radius: Self.wakeRadius, identifier: Self.wakeRegionId)
        r.notifyOnExit = true
        r.notifyOnEntry = false
        lm.startMonitoring(for: r)
    }

    private func stopWakeRegion() {
        for r in lm.monitoredRegions where r.identifier == Self.wakeRegionId { lm.stopMonitoring(for: r) }
    }

    func locationManager(_ manager: CLLocationManager, didExitRegion region: CLRegion) {
        let isArea = region.identifier == Self.areaRegionId
        guard region.identifier == Self.wakeRegionId || isArea else { return }
        if !running { resumeIfEnabled() }       // iOS relaunched the app for the geofence
        if sleeping { wake() }
        // left the area: unwatched cameras may be ahead, so watch the ones nearest to here instead
        if isArea {
            fencesDirty = true
            if let here = manager.location { updateCamFences(here) }
        }
    }

    /// The car entered the circle around a camera: iOS woke (or relaunched) TCK, even if it was
    /// not open. Start GPS; the normal alert (with direction and speed limit) follows.
    func locationManager(_ manager: CLLocationManager, didEnterRegion region: CLRegion) {
        guard region.identifier.hasPrefix(Self.camRegionPrefix) else { return }
        if !running { resumeIfEnabled() }
        if sleeping { wake() }
    }

    func locationManager(_ manager: CLLocationManager, monitoringDidFailFor region: CLRegion?, withError error: Error) {
        guard let id = region?.identifier, id.hasPrefix(Self.camRegionPrefix) || id == Self.areaRegionId else { return }
        fencesDirty = true          // try again with the next GPS position
    }

    // MARK: camera geofences (wake TCK near a camera, even when it is not open)

    /// Circle size: a little more than the alert distance, so GPS is on and has a good fix
    /// before the normal alert point. iOS notices a circle late by a few hundred metres at times.
    private var fenceRadius: CLLocationDistance {
        min(max(alertDist + 500, 1000), 2000, lm.maximumRegionMonitoringDistance)
    }

    /// Circles need "Always" with precise location, and only while alerts are on (not after Stop).
    private var canUseFences: Bool {
        isEnabled && lm.authorizationStatus == .authorizedAlways && lm.accuracyAuthorization == .fullAccuracy
            && CLLocationManager.isMonitoringAvailable(for: CLCircularRegion.self)
    }

    /// Watch the cameras nearest to `here` (circles that are already right are left alone).
    private func updateCamFences(_ here: CLLocation) {
        guard canUseFences else { stopCamFences(); return }
        let r = fenceRadius
        let lat = here.coordinate.latitude, lon = here.coordinate.longitude
        let sorted: [(cam: Cam, d: Double)] = allCams.map { (cam: $0, d: Self.dist(lat, lon, $0.lat, $0.lon)) }.sorted { $0.d < $1.d }
        var picked: [(cam: Cam, d: Double)] = []
        for item in sorted {
            if picked.count >= Self.maxCamRegions { break }
            // cameras at the same spot (one per direction) share one circle
            if picked.contains(where: { Self.dist($0.cam.lat, $0.cam.lon, item.cam.lat, item.cam.lon) < 150 }) { continue }
            picked.append(item)
        }
        let wanted = Dictionary(picked.map { (Self.camRegionPrefix + $0.cam.id, $0.cam) }, uniquingKeysWith: { a, _ in a })

        var kept = Set<String>()
        for region in lm.monitoredRegions where region.identifier.hasPrefix(Self.camRegionPrefix) {
            if let c = wanted[region.identifier], let circle = region as? CLCircularRegion, abs(circle.radius - r) < 1,
               Self.dist(circle.center.latitude, circle.center.longitude, c.lat, c.lon) < 5 {
                kept.insert(region.identifier)
            } else {
                lm.stopMonitoring(for: region)
            }
        }
        for (id, c) in wanted where !kept.contains(id) {
            let circle = CLCircularRegion(center: CLLocationCoordinate2D(latitude: c.lat, longitude: c.lon), radius: r, identifier: id)
            circle.notifyOnEntry = true
            circle.notifyOnExit = false
            lm.startMonitoring(for: circle)
        }

        // the "area" circle around here: every camera that is not watched lies beyond it
        let farthest = picked.last?.d ?? 0
        let areaR: CLLocationDistance = picked.count < Self.maxCamRegions ? 3000 : min(max(farthest - r, 1000), 3000)
        for region in lm.monitoredRegions where region.identifier == Self.areaRegionId { lm.stopMonitoring(for: region) }
        let area = CLCircularRegion(center: here.coordinate, radius: min(areaR, lm.maximumRegionMonitoringDistance),
                                    identifier: Self.areaRegionId)
        area.notifyOnEntry = false
        area.notifyOnExit = true
        lm.startMonitoring(for: area)
        fenceCenter = here
        fencesDirty = false
    }

    private func stopCamFences() {
        for region in lm.monitoredRegions
        where region.identifier.hasPrefix(Self.camRegionPrefix) || region.identifier == Self.areaRegionId {
            lm.stopMonitoring(for: region)
        }
        fenceCenter = nil
    }

    /// Checked with every GPS position (cheap): pick the nearest cameras again after 2 km of
    /// driving, or when the camera list, the user's own cameras or the alert distance changed.
    private func maybeUpdateCamFences(_ loc: CLLocation) {
        guard canUseFences else { return }
        let moved = fenceCenter.map { loc.distance(from: $0) } ?? .infinity
        if fencesDirty || moved > 2000 { updateCamFences(loc) }
    }

    // MARK: voice alerts

    func setVoiceMode(_ v: String) {
        UserDefaults.standard.set(v, forKey: Self.kVoice)
    }

    /// "Listen" button in the settings: plays a sample alert in the chosen mode (even if sound is off).
    func preview(_ v: String?) {
        let mode = v ?? voiceMode
        let p = Self.voicePrefix(mode)
        let name = p.isEmpty ? "warn" : (Self.soundURL(p + "warn_60") != nil ? p + "warn_60" : p + "warn")
        playSound(Self.soundURL(name) != nil ? name : "warn", force: true)
    }

    /// Voice modes: "voice" = man's voice (v_* files), "female" = woman's voice (f_* files), "beep" = tones.
    private static func voicePrefix(_ mode: String) -> String {
        switch mode {
        case "voice": return "v_"
        case "female": return "f_"
        default: return ""
        }
    }

    /// Name of the sound file for an alert: the Kurdish sentence when voice mode is on
    /// (with the speed limit spoken when there is a recording for it), otherwise the tone.
    private func soundName(_ kind: String, limit: Int? = nil) -> String {
        let p = Self.voicePrefix(voiceMode)
        guard !p.isEmpty else { return kind }
        var candidates: [String] = []
        if kind == "warn", let l = limit { candidates.append(p + "warn_\(l)") }
        candidates.append(p + kind)
        for c in candidates where Self.soundURL(c) != nil { return c }
        return kind
    }

    private static func soundURL(_ name: String) -> URL? {
        Bundle.main.url(forResource: name, withExtension: "wav", subdirectory: "public")
            ?? Bundle.main.url(forResource: name, withExtension: "wav", subdirectory: "public/voice")
    }

    /// True while camera alerts are on (the person has not pressed Stop).
    var isEnabled: Bool { UserDefaults.standard.bool(forKey: Self.kEnabled) }

    /// The phone's latest known position (for opening the map where the driver is).
    var lastKnown: CLLocationCoordinate2D? {
        let st = lm.authorizationStatus
        guard st == .authorizedAlways || st == .authorizedWhenInUse else { return nil }
        return (lastFix ?? lm.location)?.coordinate
    }

    /// TCK was opened on the car screen: driving is about to start, so a parked-car GPS sleep ends now.
    func carConnected() {
        if running && sleeping { wake() }
    }

    /// The person swiped the app away: iOS may not relaunch it, so say clearly that alerts stopped.
    func appWillTerminate() {
        guard isEnabled else { return }
        KameraLive.end()
        Self.postNow(id: "kg.stopped", title: "TCK — ئاگادارکردنەوەی کامێرا ڕاوەستا",
                     body: "ئەپەکەت داخست، بۆیە ئاگادارکردنەوە ڕاوەستا. دەست لێرە بدە بۆ دەستپێکردنەوە. جاری داهاتوو ئەپەکە دامەخە، تەنها بگەڕێوە بۆ Home Screen.")
        Thread.sleep(forTimeInterval: 0.4)   // give the notification time to be handed to the system
    }

    private static var isTestFlight: Bool {
        Bundle.main.appStoreReceiptURL?.lastPathComponent == "sandboxReceipt"
    }

    private static func postNow(id: String, title: String, body: String) {
        let c = UNMutableNotificationContent()
        c.title = title
        c.body = body
        c.sound = .default
        let req = UNNotificationRequest(identifier: id, content: c,
                                        trigger: UNTimeIntervalNotificationTrigger(timeInterval: 1, repeats: false))
        UNUserNotificationCenter.current().add(req)
    }

    private func startSignificantChanges() {
        guard CLLocationManager.significantLocationChangeMonitoringAvailable() else { return }
        lm.startMonitoringSignificantLocationChanges()
    }

    private func beginBackgroundSession() {
        if #available(iOS 17.0, *), bgSession == nil { bgSession = CLBackgroundActivitySession() }
    }

    private func endBackgroundSession() {
        if #available(iOS 17.0, *) { (bgSession as? CLBackgroundActivitySession)?.invalidate() }
        bgSession = nil
    }

    private func resetDrive() {
        prev = nil; heading = nil; kmh = 0; alerted.removeAll(); zone = nil; lastPassed = nil; restSpot = nil
    }

    private func startLocationIfAllowed() {
        guard running else { return }
        let st = lm.authorizationStatus
        if st == .authorizedAlways || st == .authorizedWhenInUse { lm.startUpdatingLocation() }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        askAlwaysIfNeeded()
        startLocationIfAllowed()
        // camera circles only work with "Always" + precise location; they come back with the next GPS position
        if manager.authorizationStatus != .authorizedAlways || manager.accuracyAuthorization != .fullAccuracy {
            if fenceCenter != nil { stopCamFences() }
        }
        fencesDirty = true
    }

    /// Background alerts, the parked-car geofence and relaunch after a restart all need
    /// "Always". The page's own location watcher now only asks for "While Using", so ask here.
    private func askAlwaysIfNeeded() {
        guard running else { return }
        let st = lm.authorizationStatus
        if st == .notDetermined {
            lm.requestAlwaysAuthorization()
        } else if st == .authorizedWhenInUse && !UserDefaults.standard.bool(forKey: "kg.askedAlways") {
            UserDefaults.standard.set(true, forKey: "kg.askedAlways")
            lm.requestAlwaysAuthorization()
        }
    }

    // MARK: camera list (downloaded and cached so it also works with weak signal)

    private static func cacheURL(_ name: String) -> URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent(name)
    }

    private func refreshCams() {
        let group = DispatchGroup()
        var official: Data?, community: Data?
        for (path, file) in [("/cameras.json", "cams_official.json"), ("/api/cameras", "cams_community.json")] {
            guard let url = URL(string: Self.site + path) else { continue }
            group.enter()
            var req = URLRequest(url: url); req.cachePolicy = .reloadIgnoringLocalCacheData; req.timeoutInterval = 15
            URLSession.shared.dataTask(with: req) { data, resp, _ in
                DispatchQueue.main.async {
                    if let data = data, (resp as? HTTPURLResponse)?.statusCode == 200,
                       path != "/cameras.json" || !Self.parseCams(data).isEmpty {
                        try? data.write(to: Self.cacheURL(file), options: .atomic)
                        if path == "/cameras.json" { official = data } else { community = data }
                    }
                    group.leave()
                }
            }.resume()
        }
        group.notify(queue: .main) { [weak self] in
            guard let self = self, official != nil || community != nil else { return }
            self.cams = Self.parseCams(official ?? (try? Data(contentsOf: Self.cacheURL("cams_official.json"))))
                      + Self.parseCams(community ?? (try? Data(contentsOf: Self.cacheURL("cams_community.json"))))
            // new cameras: watch the nearest ones again
            self.fencesDirty = true
            if self.running, let f = self.lastFix { self.maybeUpdateCamFences(f) }
        }
    }

    private static func parseCams(_ data: Data?) -> [Cam] {
        guard let data = data, let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let list = obj["cameras"] as? [[String: Any]] else { return [] }
        return parseCamList(list)
    }

    private static func parseCamList(_ list: [[String: Any]]) -> [Cam] {
        list.compactMap { c in
            guard let lat = (c["lat"] as? NSNumber)?.doubleValue, let lon = (c["lon"] as? NSNumber)?.doubleValue else { return nil }
            let id = (c["id"] as? String) ?? (c["id"] as? NSNumber)?.stringValue ?? "\(lat),\(lon)"
            let sp = (c["speed"] as? NSNumber)?.intValue
            return Cam(id: id, lat: lat, lon: lon, speed: (sp ?? 0) > 0 ? sp : nil)
        }
    }

    private var allCams: [Cam] { cams + userCams }

    // MARK: geo helpers (same formulas as the web page)

    private static let rad = Double.pi / 180
    private static func dist(_ a: Double, _ b: Double, _ c: Double, _ d: Double) -> Double {
        let dLat = (c - a) * rad, dLon = (d - b) * rad
        let x = pow(sin(dLat / 2), 2) + cos(a * rad) * cos(c * rad) * pow(sin(dLon / 2), 2)
        return 2 * 6371000 * asin(min(1, sqrt(x)))
    }
    private static func bearing(_ a: Double, _ b: Double, _ c: Double, _ d: Double) -> Double {
        let y = sin((d - b) * rad) * cos(c * rad)
        let x = cos(a * rad) * sin(c * rad) - sin(a * rad) * cos(c * rad) * cos((d - b) * rad)
        return (atan2(y, x) / rad + 360).truncatingRemainder(dividingBy: 360)
    }
    private static func angDiff(_ a: Double, _ b: Double) -> Double {
        let d = abs(a - b).truncatingRemainder(dividingBy: 360); return d > 180 ? 360 - d : d
    }
    private static func fmtDist(_ d: Double) -> String {
        d >= 1000 ? String(format: "%.1f کم", d / 1000) : "\(max(0, Int((d / 10).rounded()) * 10)) م"
    }

    // MARK: position handling

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        // paused with «وەستان» and a significant change arrived: is this the next drive?
        if !running && UIApplication.shared.applicationState != .active { resumeIfEnabled() }
        guard running else { return }
        // long drives: fetch the newest camera lists every 6 hours (does nothing without internet)
        if Date().timeIntervalSince(lastNetRefresh) > 6 * 3600 { lastNetRefresh = Date(); refreshCams() }
        if sleeping {
            // a significant change while parked: wake only if we really moved away from the parked spot
            if let p = lastFix, let n = locations.last, n.distance(from: p) < Self.wakeRadius,
               UIApplication.shared.applicationState != .active { return }
            wake()
        }
        for loc in locations where loc.horizontalAccuracy >= 0 && loc.horizontalAccuracy < 100 {
            lastFix = loc
            onPosition(loc)
        }
        if let f = lastFix, Date().timeIntervalSince(f.timestamp) < 120 { maybeUpdateCamFences(f) }
        // smart GPS: while the app is not on screen, pause precise GPS when parked to save battery
        if !sleeping {
            let moving = lastFix.map { isReallyMoving($0) } ?? false
            if moving || UIApplication.shared.applicationState == .active { lastMoving = Date() }
            else if Date().timeIntervalSince(lastMoving) > Self.idleSleep { sleepGPS() }
        }
    }

    /// True only for real movement: an exact GPS speed of 10 km/h or more, or 150 m from where
    /// the phone stood. Position jumps indoors (Wi-Fi / weak GPS) do not count.
    private func isReallyMoving(_ loc: CLLocation) -> Bool {
        if loc.speed >= 0 && loc.speedAccuracy >= 0 && loc.speedAccuracy < 1.5 && loc.speed * 3.6 >= 10 {
            restSpot = loc
            return true
        }
        guard let spot = restSpot else { restSpot = loc; return true }
        if loc.distance(from: spot) > Self.wakeRadius { restSpot = loc; return true }
        return false
    }

    private func onPosition(_ loc: CLLocation) {
        let lat = loc.coordinate.latitude, lon = loc.coordinate.longitude, ts = loc.timestamp, acc = loc.horizontalAccuracy
        var k: Double? = loc.speed >= 0 ? loc.speed * 3.6 : nil
        if let p = prev {
            let d = Self.dist(p.lat, p.lon, lat, lon), dt = ts.timeIntervalSince(p.t)
            if k == nil && dt > 0.5 { k = d / dt * 3.6 }
            if d >= 12 && acc < 60 { heading = Self.bearing(p.lat, p.lon, lat, lon); prev = (lat, lon, ts) }
        } else { prev = (lat, lon, ts) }
        if loc.course >= 0, let kk = k, kk > 8 { heading = loc.course }
        // GPS (Doppler) speed is exact and has no delay when iOS says it is accurate: use it as it is.
        // Only a speed worked out from two positions (no GPS speed) is smoothed.
        if let kk = k {
            if loc.speed >= 0 && loc.speedAccuracy >= 0 && loc.speedAccuracy < 1.5 { kmh = kk }
            else { kmh = kmh * 0.3 + kk * 0.7 }
        }
        if kmh < 1 { kmh = 0 }
        if kmh >= 10 { lastDriving = Date() }
        updateScreenAwake()
        if UIApplication.shared.applicationState == .active { KameraBridgeViewController.current?.showSpeed(kmh) }
        if !armed && kmh >= armAt { armed = true; announceArmed() }

        if let z = zone {
            let step = Self.dist(z.last.0, z.last.1, lat, lon)
            if acc < 60 && step < 600 { z.dist += step }
            z.last = (lat, lon)
            if z.dist > 8000 || ts.timeIntervalSince(z.t0) > 15 * 60 { zone = nil }
        }
        processCams(lat, lon, ts)
    }

    private var armAt: Double { resumedInBackground ? Self.armKmhRelaunch : Self.armKmh }

    /// Alerts just switched on. On screen the page shows its own message; in the background
    /// (app on the Home Screen or phone locked) say so with a quiet notification, so the
    /// driver knows TCK is working even before the first camera.
    private func announceArmed() {
        guard UIApplication.shared.applicationState != .active else { return }
        let c = UNMutableNotificationContent()
        c.title = "✅ TCK — ئاگادارکردنەوەی کامێرا چالاک بوو"
        c.body = "خێرایی \(Int(kmh.rounded())) km/h. کە لە کامێرایەک نزیک بوویتەوە ئاگادارت دەکەمەوە."
        if #available(iOS 15.0, *) { c.interruptionLevel = .passive }
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "kg.armed", content: c, trigger: nil))
    }

    private func markGroup(_ c: Cam, _ rec: Rec) {
        // two cameras at the same spot (one per direction) alert only once
        for o in allCams where Self.dist(c.lat, c.lon, o.lat, o.lon) < 60 { alerted[o.id] = rec }
    }

    private func processCams(_ lat: Double, _ lon: Double, _ ts: Date) {
        var best: (c: Cam, d: Double)?
        for c in allCams {
            let d = Self.dist(lat, lon, c.lat, c.lon)
            let rec = alerted[c.id]
            if d > alertDist + 300 && rec != nil { alerted[c.id] = nil }
            if d > 6000 { continue }
            let ahead = heading == nil || d < 35 || Self.angDiff(Self.bearing(lat, lon, c.lat, c.lon), heading ?? 0) <= 50
            if !ahead {
                if let r = rec, !r.passed, d < 300 {
                    r.passed = true
                    if let sp = c.speed { lastPassed = c; if d < 150 { zone = Zone(limit: sp, t0: ts, last: (lat, lon)) } }
                }
                continue
            }
            if rec?.passed == true { continue }
            if d <= alertDist && d < (best?.d ?? .infinity) { best = (c, d) }
        }
        checkZone(ts)
        updateLive(best)

        guard let hit = best, kmh >= 10, armed else { return }
        let c = hit.c, d = hit.d
        let rec: Rec
        if let r = alerted[c.id] { rec = r } else { rec = Rec(); markGroup(c, rec) }
        let over = c.speed.map { kmh > Double($0) + margin } ?? false
        let limitText = c.speed.map { " — سنوور \($0) km/h" } ?? ""
        if rec.stage < 1 {
            rec.stage = 1
            if over {
                rec.urgentSent = true; lastUrgentSound = Date()
                notify("⚠️ خێراییت کەم بکەرەوە!", "کامێرا \(Self.fmtDist(d)) لە پێشەوە\(limitText)", sound: soundName("urgent"))
            } else {
                notify("📷 کامێرا لە پێشەوەیە", Self.fmtDist(d) + limitText, sound: soundName("warn", limit: c.speed))
            }
        } else if over {
            if !rec.urgentSent {
                rec.urgentSent = true; lastUrgentSound = Date()
                notify("⚠️ خێراییت کەم بکەرەوە!", "کامێرا \(Self.fmtDist(d)) لە پێشەوە\(limitText)", sound: soundName("urgent"))
            } else if Date().timeIntervalSince(lastUrgentSound) > 6 {
                lastUrgentSound = Date(); _ = playSound("urgent")   // keep reminding while still too fast
            }
        }
    }

    /// Lock screen / Dynamic Island: next camera ahead, its limit, speed, average-speed zone.
    private func updateLive(_ best: (c: Cam, d: Double)?) {
        let show = armed && kmh >= 10 ? best : nil
        let over = show.flatMap { b in b.c.speed.map { kmh > Double($0) + margin } } ?? false
        var zAvg = 0, zLim = 0
        if let z = zone {
            zLim = z.limit
            let secs = Date().timeIntervalSince(z.t0)
            if secs > 10 && z.dist >= 100 { zAvg = Int((z.dist / secs * 3.6).rounded()) }
        }
        KameraLive.update(dist: show?.d, limit: show?.c.speed, kmh: kmh, over: over, zoneAvg: zAvg, zoneLimit: zLim,
                          armAt: armed ? 0 : Int(armAt))
        KameraCar.update(dist: show?.d, limit: show?.c.speed, kmh: kmh, over: over, zoneAvg: zAvg, zoneLimit: zLim,
                         armAt: armed ? 0 : Int(armAt))
    }

    private func checkZone(_ ts: Date) {
        guard let z = zone else { return }
        let secs = ts.timeIntervalSince(z.t0)
        guard secs > 10, z.dist >= 100 else { return }
        let avg = z.dist / secs * 3.6
        if avg > Double(z.limit) + margin && Date().timeIntervalSince(z.warnedAt) > 20 {
            z.warnedAt = Date()
            notify("⚠️ تێکڕای خێراییت زیاترە", "تێکڕا \(Int(avg.rounded())) — سنوور \(z.limit) km/h", sound: soundName("avg"))
        }
    }

    // MARK: alert output

    private func notify(_ title: String, _ body: String, sound: String) {
        let played = playSound(sound)
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        // if the app already played the sound itself, the banner stays silent (no double sound)
        if !played && soundOn { content.sound = UNNotificationSound(named: UNNotificationSoundName(sound + ".wav")) }
        if #available(iOS 15.0, *) { content.interruptionLevel = .timeSensitive }
        let req = UNNotificationRequest(identifier: "kamera-" + UUID().uuidString, content: content, trigger: nil)
        UNUserNotificationCenter.current().add(req, withCompletionHandler: nil)
    }

    /// Plays the alert through the speaker even when the silent switch is on, and lowers music meanwhile.
    @discardableResult
    private func playSound(_ name: String, force: Bool = false) -> Bool {
        guard soundOn || force, let url = Self.soundURL(name) else { return false }
        player?.stop()            // a new alert replaces one still playing
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .default, options: [.duckOthers])
            try session.setActive(true)
            let p = try AVAudioPlayer(contentsOf: url)
            p.delegate = self
            p.volume = 1
            p.prepareToPlay()
            guard p.play() else { releaseAudio(); return false }
            player = p
            return true
        } catch {
            releaseAudio()
            return false
        }
    }

    /// Give the sound back to other apps (music, calls, navigation) as soon as an alert is over,
    /// also when it could not play, so they are never left turned down.
    private func releaseAudio() {
        player = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        guard player === self.player else { return }
        releaseAudio()
    }

    func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        guard player === self.player else { return }
        releaseAudio()
    }

    /// Notification sounds must sit in Library/Sounds (or the bundle root) — copy them there once.
    private func installNotificationSounds() {
        let fm = FileManager.default
        guard let lib = fm.urls(for: .libraryDirectory, in: .userDomainMask).first else { return }
        let dir = lib.appendingPathComponent("Sounds")
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true)
        let lines = ["warn", "urgent", "avg"] + [30, 40, 50, 60, 70, 80, 90, 100, 110, 120].map { "warn_\($0)" }
        let voice = ["v_", "f_"].flatMap { p in lines.map { p + $0 } }   // man's and woman's voice
        for n in ["warn", "urgent", "avg"] + voice {
            guard let src = Self.soundURL(n) else { continue }
            let dst = dir.appendingPathComponent(n + ".wav")
            try? fm.removeItem(at: dst)
            try? fm.copyItem(at: src, to: dst)
        }
    }

    // MARK: script injected into camera.4chra.com

    static let hookJS = """
    (function () {
      if (window.__kgInstalled) return; window.__kgInstalled = true;
      // In the iPhone app the alert sounds are played natively (KameraGuard.playSound), so the
      // page's "tap the screen to turn on sound" hint (Web Audio unlock) is not needed here.
      try { var st = document.createElement('style'); st.textContent = '#tapSound{display:none!important}';
            (document.head || document.documentElement).appendChild(st); } catch (e) {}
      function post(m) { try { window.webkit.messageHandlers.kameraGuard.postMessage(m); } catch (e) {} }
      function read(k, d) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
      function state(cmd) {
        var kc = window.__kc;
        return { cmd: cmd, settings: read('kc_settings', {}), userCams: read('kc_user_cams', []),
                 armed: !!(kc && kc.S && kc.S.armed) };
      }
      function hook() {
        var C = window.Capacitor;
        if (!C || typeof C.nativePromise !== 'function' || typeof C.nativeCallback !== 'function') return false;
        if (C.__kg) return true; C.__kg = true;
        var np = C.nativePromise, nc = C.nativeCallback;
        C.nativePromise = function (p, m) {
          if (p === 'LocalNotifications' && m === 'schedule') return Promise.resolve({ notifications: [] });
          if (p === 'BackgroundGeolocation' && m === 'removeWatcher') post({ cmd: 'stop' });
          return np.apply(C, arguments);
        };
        C.nativeCallback = function (p, m, o) {
          var a = Array.prototype.slice.call(arguments);
          if (p === 'BackgroundGeolocation' && m === 'addWatcher') {
            post(state('start'));
            // Background work is done natively by KameraGuard (with smart GPS sleep). The page's
            // watcher only feeds the map while it is on screen, so it must not keep GPS on in the
            // background (that kept the blue location pill on for ever).
            if (o && typeof o === 'object' && o.backgroundMessage != null) {
              var c = {}; for (var k in o) if (k !== 'backgroundMessage' && k !== 'backgroundTitle') c[k] = o[k];
              a[2] = c;
            }
          }
          return nc.apply(C, a);
        };
        return true;
      }
      if (!hook()) { var n = 0, t = setInterval(function () { if (hook() || ++n > 200) clearInterval(t); }, 50); }
      var si = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k) {
        var r = si.apply(this, arguments);
        if (k === 'kc_settings' || k === 'kc_user_cams') post(state('settings'));
        return r;
      };
    })();
    """
}
