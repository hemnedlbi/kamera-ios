/*
 TCK — share, rate and "new version" prompt.
 Design & Development Hemn A.Muhammad
*/

import UIKit

enum KameraApp {
    static let appStoreId = "6839332809"
    static var storeURL: URL { URL(string: "https://apps.apple.com/app/id\(appStoreId)")! }

    private static var topVC: UIViewController? {
        let scene = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .first { $0.activationState == .foregroundActive } ?? UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        var vc = scene?.windows.first { $0.isKeyWindow }?.rootViewController ?? scene?.windows.first?.rootViewController
        while let p = vc?.presentedViewController { vc = p }
        return vc
    }

    /// "Send the app to a friend" in the settings.
    static func share() {
        guard let vc = topVC else { return }
        let text = "TCK – ئاگادارکردنەوەی کامێراکانی خێرایی هاتووچۆی کوردستان. پێش گەیشتن بە کامێرا ئاگادارت دەکاتەوە:"
        let av = UIActivityViewController(activityItems: [text, storeURL], applicationActivities: nil)
        if let pop = av.popoverPresentationController {
            pop.sourceView = vc.view
            pop.sourceRect = CGRect(x: vc.view.bounds.midX, y: vc.view.bounds.maxY - 40, width: 1, height: 1)
        }
        vc.present(av, animated: true)
    }

    /// "Rate on the App Store" in the settings: opens the review page.
    static func rate() {
        guard let url = URL(string: "https://apps.apple.com/app/id\(appStoreId)?action=write-review") else { return }
        UIApplication.shared.open(url)
    }

    // MARK: new version prompt

    private static let kLastCheck = "kg.updateCheck", kSkipped = "kg.updateSkipped"

    /// Called when the app comes to the screen. At most every 12 hours it asks the App Store
    /// for the newest version; if it is newer than this one, it offers to update.
    static func checkForUpdate() {
        let d = UserDefaults.standard
        guard Date().timeIntervalSince1970 - d.double(forKey: kLastCheck) > 12 * 3600 else { return }
        guard let url = URL(string: "https://itunes.apple.com/lookup?id=\(appStoreId)&country=iq&t=\(Int(Date().timeIntervalSince1970))") else { return }
        var req = URLRequest(url: url); req.cachePolicy = .reloadIgnoringLocalCacheData; req.timeoutInterval = 15
        URLSession.shared.dataTask(with: req) { data, _, _ in
            guard let data = data,
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let r = (obj["results"] as? [[String: Any]])?.first,
                  let store = r["version"] as? String else { return }
            DispatchQueue.main.async {
                d.set(Date().timeIntervalSince1970, forKey: kLastCheck)
                let mine = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
                guard isNewer(store, than: mine), d.string(forKey: kSkipped) != store else { return }
                showUpdate(store, notes: r["releaseNotes"] as? String)
            }
        }.resume()
    }

    static func isNewer(_ a: String, than b: String) -> Bool {
        let x = a.split(separator: ".").map { Int($0) ?? 0 }, y = b.split(separator: ".").map { Int($0) ?? 0 }
        for i in 0..<max(x.count, y.count) {
            let p = i < x.count ? x[i] : 0, q = i < y.count ? y[i] : 0
            if p != q { return p > q }
        }
        return false
    }

    private static func showUpdate(_ version: String, notes: String?) {
        guard let vc = topVC, vc.presentedViewController == nil else { return }
        var msg = "وەشانی \(version)ی TCK ئامادەیە."
        if let n = notes, !n.isEmpty { msg += "\n\n" + String(n.prefix(300)) }
        let a = UIAlertController(title: "نوێکردنەوەی نوێ 🎉", message: msg, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "نوێکردنەوە", style: .default) { _ in UIApplication.shared.open(storeURL) })
        a.addAction(UIAlertAction(title: "دواتر", style: .cancel))
        a.addAction(UIAlertAction(title: "بۆ ئەم وەشانە پیشانی مەدە", style: .destructive) { _ in
            UserDefaults.standard.set(version, forKey: kSkipped)
        })
        vc.present(a, animated: true)
    }
}
