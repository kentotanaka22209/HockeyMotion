import Foundation
import HockeyMotionCore
import SwiftUI
import UniformTypeIdentifiers

public struct MovieFileTransferable: Transferable {
    public let url: URL

    public static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(contentType: .movie) { movie in
            SentTransferredFile(movie.url)
        } importing: { received in
            let dst = FileManager.default.temporaryDirectory.appendingPathComponent("hm_pick_\(UUID().uuidString).mov")
            try FileManager.default.copyItem(at: received.file, to: dst)
            return Self(url: dst)
        }
    }
}

public struct HyMotionJSONDocument: FileDocument {
    public static var readableContentTypes: [UTType] { [.json] }
    public var data: Data

    public init(doc: AnalysisResult) {
        self.data = (try? JSONEncoder().encode(doc)) ?? Data()
    }

    public init(configuration: ReadConfiguration) throws {
        self.data = configuration.file.regularFileContents ?? Data()
    }

    public func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: data)
    }
}

@main
struct HockeyMotionApp: App {
    @StateObject private var store = LibraryStore()
    @State private var selectedTab = 0
    @State private var selectedProForAnalyze: ProLibraryItem?
    @State private var pastSessionToCompare: AnalysisResult?
    @State private var settings = AnalyzerSettings()

    var body: some Scene {
        WindowGroup {
            TabView(selection: $selectedTab) {
                AnalyzeTabView(
                    store: store,
                    settings: $settings,
                    externalProSelection: $selectedProForAnalyze,
                    externalPastCompare: $pastSessionToCompare
                )
                .tabItem { Label("解析", systemImage: "figure.hockey") }
                .tag(0)

                LiveCoachTabView(settings: settings)
                    .tabItem { Label("ライブ練習", systemImage: "bolt.fill") }
                    .tag(1)

                ProLibraryTabView(store: store) { item in
                    selectedProForAnalyze = item
                    selectedTab = 0
                }
                .tabItem { Label("プロお手本", systemImage: "star.fill") }
                .tag(2)

                HistoryTabView(store: store) { pastDoc in
                    pastSessionToCompare = pastDoc
                    selectedTab = 0
                }
                .tabItem { Label("履歴・成長", systemImage: "chart.xyaxis.line") }
                .tag(3)
            }
            .tint(Color(red: 0.133, green: 0.827, blue: 0.933))
            .preferredColorScheme(.dark)
        }
    }
}
