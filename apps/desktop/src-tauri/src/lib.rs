// Coquille Tauri : aucune logique métier en Rust (ADR-002). Tout vit dans le code TypeScript.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .run(tauri::generate_context!())
    .expect("Impossible de démarrer l'application Timbak");
}
