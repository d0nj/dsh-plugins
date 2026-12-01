use std::borrow::Cow;

use ast_grep_core::matcher::{Pattern, PatternBuilder};
use ast_grep_core::tree_sitter::{LanguageExt, StrDoc, TSLanguage};
use ast_grep_core::{Language, PatternError};

#[derive(Clone)]
pub struct Native {
    ts: TSLanguage,
    expando: char,
}

impl Native {
    fn new(ts: TSLanguage, expando: char) -> Self {
        Self { ts, expando }
    }

    pub fn get_language(&self) -> TSLanguage {
        self.ts.clone()
    }

    pub fn id_for(&self, kind: &str) -> u16 {
        self.ts.id_for_node_kind(kind, true)
    }
}

impl Language for Native {
    fn expando_char(&self) -> char {
        self.expando
    }

    fn pre_process_pattern<'q>(&self, query: &'q str) -> Cow<'q, str> {
        match self.expando {
            '$' => Cow::Borrowed(query),
            expando => Cow::Owned(query.replace('$', &expando.to_string())),
        }
    }

    fn kind_to_id(&self, kind: &str) -> u16 {
        self.ts.id_for_node_kind(kind, true)
    }

    fn field_to_id(&self, field: &str) -> Option<u16> {
        self.ts.field_id_for_name(field).map(|id| id.get())
    }

    fn build_pattern(&self, builder: &PatternBuilder) -> Result<Pattern, PatternError> {
        builder.build(|src| StrDoc::try_new(src, self.clone()))
    }
}

impl LanguageExt for Native {
    fn get_ts_language(&self) -> TSLanguage {
        self.ts.clone()
    }
}

pub struct LangSpec {
    pub id: &'static str,
    pub label: &'static str,
    pub extensions: &'static [&'static str],
    pub expando: char,
    pub root_kind: &'static str,
    language: fn() -> TSLanguage,
}

impl LangSpec {
    pub fn native(&self) -> Native {
        Native::new((self.language)(), self.expando)
    }
}

macro_rules! lang {
    ($id:literal, $label:literal, $expando:literal, $root:literal, [$($ext:literal),*], $ctor:expr) => {
        LangSpec {
            id: $id,
            label: $label,
            extensions: &[$($ext),*],
            expando: $expando,
            root_kind: $root,
            language: $ctor,
        }
    };
}

pub static LANGUAGES: &[LangSpec] = &[
    lang!("typescript", "TypeScript", '$', "program", ["ts", "mts", "cts"], || {
        tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into()
    }),
    lang!("tsx", "TSX", '$', "program", ["tsx"], || {
        tree_sitter_typescript::LANGUAGE_TSX.into()
    }),
    lang!("javascript", "JavaScript", '$', "program", ["js", "mjs", "cjs", "jsx"], || {
        tree_sitter_javascript::LANGUAGE.into()
    }),
    lang!("json", "JSON", '$', "document", ["json", "jsonc"], || {
        tree_sitter_json::LANGUAGE.into()
    }),
    lang!("rust", "Rust", 'µ', "source_file", ["rs"], || {
        tree_sitter_rust::LANGUAGE.into()
    }),
    lang!("python", "Python", 'µ', "module", ["py", "pyi"], || {
        tree_sitter_python::LANGUAGE.into()
    }),
    lang!("bash", "Bash", '$', "program", ["sh", "bash", "zsh"], || {
        tree_sitter_bash::LANGUAGE.into()
    }),
    lang!("markdown", "Markdown", '$', "document", ["md", "markdown"], || {
        tree_sitter_md::LANGUAGE.into()
    }),
    lang!("yaml", "YAML", '$', "stream", ["yaml", "yml"], || {
        tree_sitter_yaml::LANGUAGE.into()
    }),
    lang!("go", "Go", 'µ', "source_file", ["go"], || {
        tree_sitter_go::LANGUAGE.into()
    }),
];

pub fn language_by_id(id: &str) -> Option<&'static LangSpec> {
    let wanted = id.trim();
    LANGUAGES.iter().find(|spec| spec.id.eq_ignore_ascii_case(wanted))
}

pub fn language_for_path(path: &str) -> Option<&'static LangSpec> {
    let extension = path.rsplit('.').next()?;
    if extension.len() == path.len() {
        return None;
    }
    LANGUAGES.iter().find(|spec| {
        spec.extensions
            .iter()
            .any(|candidate| candidate.eq_ignore_ascii_case(extension))
    })
}

pub fn supported_language_ids() -> Vec<String> {
    LANGUAGES.iter().map(|spec| spec.id.to_string()).collect()
}
