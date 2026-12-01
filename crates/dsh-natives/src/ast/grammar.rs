use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

use napi_derive::napi;
use napi::bindgen_prelude::{Buffer, Error, Result, Status};
use tree_sitter::{Language, Parser, Tree};

#[napi(object)]
pub struct GrammarStatus {
    pub id: String,
    pub installed: bool,
}

fn grammar_dir() -> &'static Mutex<Option<PathBuf>> {
    static DIR: OnceLock<Mutex<Option<PathBuf>>> = OnceLock::new();
    DIR.get_or_init(|| Mutex::new(None))
}

#[napi]
pub fn set_grammar_dir(path: String) {
    let mut guard = grammar_dir().lock().unwrap_or_else(|error| error.into_inner());
    *guard = if path.trim().is_empty() {
        None
    } else {
        Some(PathBuf::from(path))
    };
}

#[napi]
pub fn grammar_dir_path() -> Option<String> {
    grammar_dir()
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .as_ref()
        .map(|path| path.to_string_lossy().to_string())
}

pub fn wasm_grammar_file(id: &str) -> Option<PathBuf> {
    let guard = grammar_dir().lock().unwrap_or_else(|error| error.into_inner());
    let dir = guard.as_ref()?;
    let path = dir.join(format!("{id}.wasm"));
    if path.exists() {
        return Some(path);
    }
    None
}

#[cfg(feature = "wasm-grammars")]
mod wasm {
    use std::sync::{Mutex, OnceLock};

    use tree_sitter::{WasmStore, wasmtime::Engine};

    static ENGINE: OnceLock<Engine> = OnceLock::new();
    static STORE: OnceLock<Mutex<Option<WasmStore>>> = OnceLock::new();

    pub fn store_slot() -> &'static Mutex<Option<WasmStore>> {
        STORE.get_or_init(|| Mutex::new(None))
    }

    fn ensure(slot: &mut Option<WasmStore>) -> Result<(), String> {
        if slot.is_none() {
            let engine = ENGINE.get_or_init(Engine::default);
            *slot = Some(WasmStore::new(engine).map_err(|error| error.to_string())?);
        }
        Ok(())
    }

    pub fn load(name: &str, bytes: &[u8]) -> Result<tree_sitter::Language, String> {
        let slot = store_slot();
        let mut guard = slot.lock().map_err(|error| error.to_string())?;
        ensure(&mut guard)?;
        let mut store = guard.take().ok_or_else(|| "wasm store unavailable".to_string())?;
        let loaded = store.load_language(name, bytes);
        *guard = Some(store);
        loaded.map_err(|error| error.to_string())
    }

    pub fn parse(language: &tree_sitter::Language, source: &str) -> Result<tree_sitter::Tree, String> {
        let slot = store_slot();
        let mut guard = slot.lock().map_err(|error| error.to_string())?;
        ensure(&mut guard)?;
        let store = guard.take().ok_or_else(|| "wasm store unavailable".to_string())?;
        let mut parser = tree_sitter::Parser::new();
        parser.set_wasm_store(store).map_err(|error| error.to_string())?;
        let outcome = parser
            .set_language(language)
            .map_err(|error| error.to_string())
            .and_then(|()| parser.parse(source, None).ok_or_else(|| "parse failed".to_string()));
        if let Some(store) = parser.take_wasm_store() {
            *guard = Some(store);
        }
        outcome
    }
}

pub fn load_wasm_language(id: &str) -> Option<Language> {
    let path = wasm_grammar_file(id)?;
    let bytes = std::fs::read(path).ok()?;
    #[cfg(feature = "wasm-grammars")]
    {
        wasm::load(id, &bytes).ok()
    }
    #[cfg(not(feature = "wasm-grammars"))]
    {
        let _ = bytes;
        None
    }
}

pub fn parse_source(language: &Language, source: &str) -> std::result::Result<Tree, String> {
    #[cfg(feature = "wasm-grammars")]
    {
        if language.is_wasm() {
            return wasm::parse(language, source);
        }
    }
    let mut parser = Parser::new();
    parser
        .set_language(language)
        .map_err(|error| error.to_string())?;
    parser
        .parse(source, None)
        .ok_or_else(|| "parse failed".to_string())
}

#[napi]
pub fn grammar_status(ids: Vec<String>) -> Vec<GrammarStatus> {
    ids.into_iter()
        .map(|id| GrammarStatus {
            installed: wasm_grammar_file(&id).is_some(),
            id,
        })
        .collect()
}

#[napi]
pub fn decompress_zstd(data: Buffer) -> Result<Buffer> {
    let decoded = zstd::decode_all(data.as_ref())
        .map_err(|error| Error::new(Status::GenericFailure, format!("zstd rejected: {error}")))?;
    Ok(decoded.into())
}
