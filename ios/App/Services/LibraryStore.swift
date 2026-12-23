import Combine
import Foundation
import HockeyMotionCore

public struct ProLibraryItem: Identifiable, Equatable {
    public var id: String { doc.meta.clip_id }
    public var doc: AnalysisResult
    public var videoURL: URL?
    public var subtitle: String
    public var isCustom: Bool
}

@MainActor
public final class LibraryStore: ObservableObject {
    @Published public var rules: BiomechanicsRules?
    @Published public var proItems: [ProLibraryItem] = []
    @Published public var history: [AnalysisResult] = []
    @Published public var syncRepo: String = UserDefaults.standard.string(forKey: "hm_sync_repo") ?? "kentotanaka22209/HockeyMotion"
    @Published public var syncPath: String = UserDefaults.standard.string(forKey: "hm_sync_path") ?? "user_sync/history.json"
    @Published public var syncToken: String = UserDefaults.standard.string(forKey: "hm_sync_token") ?? ""

    private let fm = FileManager.default
    private var docsDir: URL { fm.urls(for: .documentDirectory, in: .userDomainMask)[0] }
    private var historyDir: URL { docsDir.appendingPathComponent("History", isDirectory: true) }
    private var customProDir: URL { docsDir.appendingPathComponent("ProLibrary", isDirectory: true) }

    public init() {
        try? fm.createDirectory(at: historyDir, withIntermediateDirectories: true)
        try? fm.createDirectory(at: customProDir, withIntermediateDirectories: true)
        loadRules()
        loadBundledAndCustomPro()
        loadHistory()
    }

    private func findResource(name: String, ext: String, subdirectory: String) -> URL? {
        if let u = Bundle.main.url(forResource: name, withExtension: ext, subdirectory: subdirectory) {
            return u
        }
        return Bundle.main.url(forResource: name, withExtension: ext)
    }

    private func loadRules() {
        if let url = findResource(name: "biomechanics_rules", ext: "json", subdirectory: "rules"),
           let data = try? Data(contentsOf: url) {
            rules = try? JSONDecoder().decode(BiomechanicsRules.self, from: data)
        }
    }

    public func loadBundledAndCustomPro() {
        var items: [ProLibraryItem] = []
        let decoder = JSONDecoder()

        if let mURL = findResource(name: "manifest", ext: "json", subdirectory: "pro_library"),
           let data = try? Data(contentsOf: mURL),
           let manifest = try? decoder.decode(ProManifest.self, from: data) {
            for entry in manifest.templates {
                let jName = (entry.json_file as NSString).deletingPathExtension
                let vName = (entry.video_file as NSString).deletingPathExtension
                let vExt = (entry.video_file as NSString).pathExtension
                if let jURL = findResource(name: jName, ext: "json", subdirectory: "pro_library"),
                   let jData = try? Data(contentsOf: jURL),
                   let doc = try? decoder.decode(AnalysisResult.self, from: jData) {
                    let vURL = findResource(name: vName, ext: vExt.isEmpty ? "mp4" : vExt, subdirectory: "pro_library")
                    items.append(ProLibraryItem(doc: doc, videoURL: vURL, subtitle: entry.subtitle ?? "", isCustom: false))
                }
            }
        }

        // Load user-registered custom Pro items from Documents/ProLibrary/
        if let files = try? fm.contentsOfDirectory(at: customProDir, includingPropertiesForKeys: nil) {
            for file in files where file.pathExtension == "json" {
                if let data = try? Data(contentsOf: file),
                   let doc = try? decoder.decode(AnalysisResult.self, from: data) {
                    let vURL = doc.meta.video_file.map { customProDir.appendingPathComponent($0) }
                    let validV = (vURL != nil && fm.fileExists(atPath: vURL!.path)) ? vURL : nil
                    items.append(ProLibraryItem(doc: doc, videoURL: validV, subtitle: "端末登録カスタムお手本", isCustom: true))
                }
            }
        }
        proItems = items
    }

    public func registerCustomPro(doc: AnalysisResult, videoSourceURL: URL) throws {
        var copy = doc
        let mp4Name = "\(doc.meta.clip_id).mp4"
        let dstMP4 = customProDir.appendingPathComponent(mp4Name)
        let dstJSON = customProDir.appendingPathComponent("\(doc.meta.clip_id).json")
        try? fm.removeItem(at: dstMP4)
        try fm.copyItem(at: videoSourceURL, to: dstMP4)
        copy.meta.video_file = mp4Name
        copy.meta.is_custom_pro = true
        copy.comparison = nil
        let encoded = try JSONEncoder().encode(copy)
        try encoded.write(to: dstJSON, options: .atomic)
        loadBundledAndCustomPro()
    }

    public func deleteCustomPro(id: String) {
        try? fm.removeItem(at: customProDir.appendingPathComponent("\(id).json"))
        try? fm.removeItem(at: customProDir.appendingPathComponent("\(id).mp4"))
        loadBundledAndCustomPro()
    }

    public func loadHistory() {
        var list: [AnalysisResult] = []
        let decoder = JSONDecoder()
        if let files = try? fm.contentsOfDirectory(at: historyDir, includingPropertiesForKeys: nil) {
            for file in files where file.pathExtension == "json" {
                if let data = try? Data(contentsOf: file),
                   let doc = try? decoder.decode(AnalysisResult.self, from: data) {
                    list.append(doc)
                }
            }
        }
        list.sort { $0.meta.created_at > $1.meta.created_at }
        history = list
    }

    public func saveSession(_ doc: AnalysisResult) {
        let dst = historyDir.appendingPathComponent("\(doc.meta.clip_id).json")
        if let data = try? JSONEncoder().encode(doc) {
            try? data.write(to: dst, options: .atomic)
            loadHistory()
        }
    }

    public func deleteSession(id: String) {
        try? fm.removeItem(at: historyDir.appendingPathComponent("\(id).json"))
        loadHistory()
    }

    public func persistSyncSettings() {
        UserDefaults.standard.set(syncRepo, forKey: "hm_sync_repo")
        UserDefaults.standard.set(syncPath, forKey: "hm_sync_path")
        UserDefaults.standard.set(syncToken, forKey: "hm_sync_token")
    }

    public func pushToGitHub() async throws -> Int {
        guard !syncToken.isEmpty, !syncRepo.isEmpty else {
            throw NSError(domain: "HockeyMotion", code: 1, userInfo: [NSLocalizedDescriptionKey: "GitHub Tokenとリポジトリを設定してください"])
        }
        let url = URL(string: "https://api.github.com/repos/\(syncRepo)/contents/\(syncPath)")!
        var sha: String?
        var getReq = URLRequest(url: url)
        getReq.setValue("Bearer \(syncToken)", forHTTPHeaderField: "Authorization")
        if let (data, resp) = try? await URLSession.shared.data(for: getReq),
           (resp as? HTTPURLResponse)?.statusCode == 200,
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            sha = obj["sha"] as? String
        }
        let payload = try JSONEncoder().encode(history)
        var body: [String: Any] = [
            "message": "Sync HockeyMotion iOS history (\(history.count) sessions)",
            "content": payload.base64EncodedString(),
        ]
        if let sha { body["sha"] = sha }
        var putReq = URLRequest(url: url)
        putReq.httpMethod = "PUT"
        putReq.setValue("Bearer \(syncToken)", forHTTPHeaderField: "Authorization")
        putReq.setValue("application/json", forHTTPHeaderField: "Content-Type")
        putReq.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (_, putResp) = try await URLSession.shared.data(for: putReq)
        guard let code = (putResp as? HTTPURLResponse)?.statusCode, (200...299).contains(code) else {
            throw NSError(domain: "HockeyMotion", code: 2, userInfo: [NSLocalizedDescriptionKey: "GitHub同期エラー"])
        }
        return history.count
    }

    public func pullFromGitHub() async throws -> Int {
        guard !syncToken.isEmpty, !syncRepo.isEmpty else {
            throw NSError(domain: "HockeyMotion", code: 1, userInfo: [NSLocalizedDescriptionKey: "GitHub Tokenとリポジトリを設定してください"])
        }
        let url = URL(string: "https://api.github.com/repos/\(syncRepo)/contents/\(syncPath)")!
        var req = URLRequest(url: url)
        req.setValue("Bearer \(syncToken)", forHTTPHeaderField: "Authorization")
        let (data, resp) = try await URLSession.shared.data(for: req)
        guard (resp as? HTTPURLResponse)?.statusCode == 200,
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let b64 = (obj["content"] as? String)?.replacingOccurrences(of: "\n", with: ""),
              let raw = Data(base64Encoded: b64) else {
            throw NSError(domain: "HockeyMotion", code: 3, userInfo: [NSLocalizedDescriptionKey: "GitHub取得エラー"])
        }
        let decoded = try JSONDecoder().decode([AnalysisResult].self, from: raw)
        for doc in decoded { saveSession(doc) }
        return decoded.count
    }
}
