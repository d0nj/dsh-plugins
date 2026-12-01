mod grammar;
mod lang;
mod rewrite;
mod search;
mod summary;

pub use grammar::{decompress_zstd, grammar_dir_path, grammar_status, set_grammar_dir, GrammarStatus};
pub use rewrite::{ast_rewrite, AstRewriteRequest, AstRewriteResponse};
pub use search::{ast_grep, AstGrepRequest, AstGrepResponse};
pub use summary::{summarize_code, SummaryRequest, SummaryResponse, SummarySegment};

pub fn supported_language_ids() -> Vec<String> {
    lang::supported_language_ids()
}
