import Foundation
import SwiftUI

// Muse en el reloj (Huawei Watch GT 4 vía HuaSideload).
//
// Flujo: la app del reloj (com.sanchezho.muse.watch) envía {"t":"muse","q":"..."}
// por el bridge; esta feature hace POST HTTPS a ask.php, espera la respuesta
// (poll) y la devuelve al reloj en partes {"t":"muse","s":"...","i":0,"n":3},
// cada mensaje < 1 KB (límite Wear Engine, ver WatchAppBridge.maxMessageBytes).
//
// Registro: copiar este archivo a HuaSideload/ en el fork y agregar
// MuseFeature() en WatchFeatures.load() (ver ios/REGISTRO.md).
// Ojo: host.bridge(for:) solo existe si el .bin de Muse va incluido (bundled)
// en la app del iPhone; instalar el .bin desde Files no crea el bridge.
@MainActor
final class MuseFeature: WatchFeature, ObservableObject {
    // Endpoint configurable: cambiar aquí si el backend se mueve.
    static let askEndpoint = URL(string: "https://sanchezho.com/muse-watch/ask.php")!
    static let tokenPlaceholder = "CAMBIA_ESTE_TOKEN"
    static let tokenDefaultsKey = "museWatchToken"
    static let pendingDefaultsKey = "museWatchPendingId"

    private weak var host: WatchFeatureHost?
    @Published private(set) var status: String = "Sin preguntas todavía"

    var watchPackages: [String] { ["com.sanchezho.muse.watch"] }

    // v17 diagnostics, read by the section view
    var p2pPacketCount: Int { host?.p2pPacketCount ?? 0 }
    var lastPingResult: String { host?.lastPingResult ?? "Ping: sin host" }
    func pingWatch() { host?.pingWatchAppFromFeature(watchPackages[0]) }

    func attach(to host: WatchFeatureHost) {
        self.host = host
    }

    private var token: String {
        let saved = UserDefaults.standard.string(forKey: Self.tokenDefaultsKey) ?? ""
        return saved.isEmpty ? Self.tokenPlaceholder : saved
    }

    func handle(_ message: [String: Any], from package: String) async -> Bool {
        guard message["t"] as? String == "muse", let question = message["q"] as? String else { return false }
        guard let bridge = host?.bridge(for: package) else {
            host?.log(.error, "⌚ Muse: sin bridge para '\(package)'")
            return false
        }
        host?.log(.info, "⌚ Muse handle from '\(package)' tokenSet=\(token != Self.tokenPlaceholder)")

        guard token != Self.tokenPlaceholder else {
            status = "Falta el token (Features → Muse)"
            send("Falta configurar el token de Muse en HuaSideload, pestaña Features.", via: bridge)
            return true
        }

        status = "Preguntando: \(question)"
        host?.log(.info, "⌚ Muse: \(question)")

        // Si quedó una respuesta pendiente de una pregunta anterior, se
        // entrega junto con el resultado de la pregunta nueva (no se
        // descarta la nueva ni se mezclan dos envíos en partes al reloj).
        var previousAnswer: String? = nil
        if let pendingId = UserDefaults.standard.string(forKey: Self.pendingDefaultsKey),
           let answer = await poll(id: pendingId, attempts: 1) {
            UserDefaults.standard.removeObject(forKey: Self.pendingDefaultsKey)
            previousAnswer = answer
        }
        func deliver(_ text: String) {
            if let previousAnswer {
                send("Respuesta anterior: \(previousAnswer)\n\n\(text)", via: bridge)
            } else {
                send(text, via: bridge)
            }
        }

        guard let id = await ask(question) else {
            status = "No pude contactar el servidor"
            deliver("No pude contactar el servidor de Muse. Revisa la conexión del iPhone.")
            return true
        }

        // Poll ~30 s máximo: iOS da ~30 s de ejecución en segundo plano;
        // si no llega, la respuesta queda en la cola y se entrega, junto
        // con el resultado de esa siguiente pregunta, al tocar un botón.
        if let answer = await poll(id: id, attempts: 10) {
            status = "Respuesta entregada"
            deliver(answer)
        } else {
            UserDefaults.standard.set(id, forKey: Self.pendingDefaultsKey)
            status = "Esperando respuesta de Muse…"
            deliver("Sigo trabajando en tu pregunta. Vuelve a tocar cualquier botón en un momento y te entrego la respuesta.")
        }
        return true
    }

    // MARK: - Backend

    private func request(method: String, query: String? = nil, body: [String: Any]? = nil) async -> [String: Any]? {
        var url = Self.askEndpoint
        if let query {
            url = URL(string: Self.askEndpoint.absoluteString + "?" + query) ?? url
        }
        var req = URLRequest(url: url)
        req.httpMethod = method
        req.timeoutInterval = 20
        req.setValue(token, forHTTPHeaderField: "X-Muse-Token")
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        }
        guard let (data, response) = try? await URLSession.shared.data(for: req),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return nil
        }
        return json
    }

    private func ask(_ question: String) async -> String? {
        let json = await request(method: "POST", body: ["q": question])
        if let answer = json?["answer"] as? String, !answer.isEmpty {
            // Respuesta inmediata del servidor (sin cola).
            return "immediate:" + answer
        }
        return json?["id"] as? String
    }

    private func poll(id: String, attempts: Int) async -> String? {
        if id.hasPrefix("immediate:") {
            return String(id.dropFirst("immediate:".count))
        }
        let encoded = id.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? id
        for attempt in 0..<attempts {
            if attempt > 0 {
                try? await Task.sleep(nanoseconds: 3_000_000_000)
            }
            if let json = await request(method: "GET", query: "id=\(encoded)"),
               json["status"] as? String == "done",
               let answer = json["answer"] as? String, !answer.isEmpty {
                return answer
            }
        }
        return nil
    }

    // MARK: - Envío al reloj en partes < 1 KB

    private func send(_ text: String, via bridge: WatchAppBridge) {
        let chunks = Self.chunks(of: text, maxChars: 220)
        for (index, chunk) in chunks.enumerated() {
            bridge.send(["t": "muse", "s": chunk, "i": index, "n": chunks.count])
        }
    }

    static func chunks(of text: String, maxChars: Int) -> [String] {
        var result: [String] = []
        var rest = Substring(text)
        while rest.count > maxChars {
            let limit = rest.index(rest.startIndex, offsetBy: maxChars)
            let window = rest[..<limit]
            let cut = window.lastIndex(of: " ") ?? limit
            result.append(String(rest[..<cut]))
            rest = rest[cut...].drop(while: { $0 == " " })
        }
        if !rest.isEmpty || result.isEmpty {
            result.append(String(rest))
        }
        return result
    }

    // MARK: - Sección en Features

    func sections() -> AnyView {
        AnyView(MuseSectionView(feature: self))
    }
}

private struct MuseSectionView: View {
    @ObservedObject var feature: MuseFeature
    @State private var tokenDraft: String =
        UserDefaults.standard.string(forKey: MuseFeature.tokenDefaultsKey) ?? ""

    var body: some View {
        Section("Muse") {
            Text(feature.status)
                .font(.footnote)
                .foregroundStyle(.secondary)
            SecureField("Token del backend", text: $tokenDraft)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
            Button("Guardar token") {
                UserDefaults.standard.set(
                    tokenDraft.trimmingCharacters(in: .whitespacesAndNewlines),
                    forKey: MuseFeature.tokenDefaultsKey)
            }
            // The values live in WatchLink (not observed here): refresh once a second
            TimelineView(.periodic(from: .now, by: 1)) { _ in
                VStack(alignment: .leading, spacing: 2) {
                    Text("P2P pkts: \(feature.p2pPacketCount)")
                    Text(feature.lastPingResult)
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
            }
            Button("Ping P2P al reloj") { feature.pingWatch() }
            Text("Endpoint: \(MuseFeature.askEndpoint.absoluteString)")
                .font(.caption2)
                .foregroundStyle(.secondary)
        }
    }
}
