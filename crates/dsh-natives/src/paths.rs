use std::path::{Component, Path, PathBuf};

pub fn resolve(cwd: &Path, given: &str) -> PathBuf {
    let candidate = Path::new(given);
    if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        cwd.join(candidate)
    }
}

pub fn relative(cwd: &Path, path: &Path) -> String {
    let normal_cwd = normalize(cwd);
    let normal_path = normalize(path);
    match normal_path.strip_prefix(&normal_cwd) {
        Ok(rest) if rest.as_os_str().is_empty() => ".".to_string(),
        Ok(rest) => slashes(rest),
        Err(_) => slashes(&normal_path),
    }
}

fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn slashes(path: &Path) -> String {
    let text = path.to_string_lossy().replace('\\', "/");
    text.strip_prefix("//?/").map(|t| t.to_string()).unwrap_or(text)
}

pub const VCS_DIRECTORIES: [&str; 6] = [".git", ".svn", ".hg", ".bzr", ".jj", ".sl"];

pub fn is_vcs_dir(name: &str) -> bool {
    VCS_DIRECTORIES.contains(&name)
}
