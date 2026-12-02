// 插件包解压：条目数、单文件、解压总量限制，拒绝路径穿越与符号链接

use std::fs;
use std::io::{Cursor, Read};
use std::path::{Component, Path, PathBuf};

const MAX_ENTRIES: usize = 512;
const MAX_ENTRY_SIZE: u64 = 32 * 1024 * 1024;
const MAX_TOTAL_SIZE: u64 = 128 * 1024 * 1024;
/// 单个插件包上限，与前端提示保持一致
pub const MAX_ARCHIVE_SIZE: usize = 32 * 1024 * 1024;

pub fn extract_zip(bytes: &[u8], dest: &Path) -> Result<(), String> {
    if bytes.len() > MAX_ARCHIVE_SIZE {
        return Err("插件包超过 32MB".into());
    }
    let mut archive =
        zip::ZipArchive::new(Cursor::new(bytes)).map_err(|e| format!("不是有效的 zip 插件包: {e}"))?;
    if archive.len() > MAX_ENTRIES {
        return Err(format!(
            "插件包条目过多（{} 个，上限 {MAX_ENTRIES}）",
            archive.len()
        ));
    }
    let mut total: u64 = 0;
    for i in 0..archive.len() {
        let mut file = archive
            .by_index(i)
            .map_err(|e| format!("读取插件包条目失败: {e}"))?;
        if file.is_dir() {
            continue;
        }
        if let Some(mode) = file.unix_mode() {
            // 拒绝符号链接，避免解压出指向外部的文件
            if mode & 0o170000 == 0o120000 {
                return Err("插件包不能包含符号链接".into());
            }
        }
        let raw_name = file.name().to_string();
        let rel = safe_rel_path(&raw_name)?;
        let declared = file.size();
        if declared > MAX_ENTRY_SIZE {
            return Err(format!("{} 超过 32MB", raw_name));
        }
        total = total.saturating_add(declared);
        if total > MAX_TOTAL_SIZE {
            return Err("插件包解压后总量超过 128MB".into());
        }
        let out_path = dest.join(&rel);
        if let Some(parent) = out_path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        // 以实际解压出来的字节数为准再校验一次，防止 zip 头伪造
        let mut buf = Vec::new();
        file.read_to_end(&mut buf)
            .map_err(|e| format!("解压 {} 失败: {e}", raw_name))?;
        if buf.len() as u64 > MAX_ENTRY_SIZE {
            return Err(format!("{} 解压后超过 32MB", raw_name));
        }
        fs::write(&out_path, &buf).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// 把 zip 内的路径规整成安全的相对路径
fn safe_rel_path(name: &str) -> Result<PathBuf, String> {
    let name = name.replace('\\', "/");
    if name.starts_with('/') || name.contains(':') {
        return Err("插件包包含非法路径".into());
    }
    let mut out = PathBuf::new();
    for part in name.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            return Err("插件包包含非法路径".into());
        }
        out.push(part);
    }
    if out.as_os_str().is_empty() {
        return Err("插件包包含非法路径".into());
    }
    if !matches!(out.components().next(), Some(Component::Normal(_))) {
        return Err("插件包包含非法路径".into());
    }
    Ok(out)
}

/// 找到真正的插件根目录：允许 zip 多包一层目录
pub fn find_plugin_root(dir: &Path) -> Option<PathBuf> {
    if dir.join("manifest.toml").is_file() {
        return Some(dir.to_path_buf());
    }
    let mut children = fs::read_dir(dir).ok()?.flatten().map(|e| e.path());
    let first = children.find(|p| p.is_dir() && p.join("manifest.toml").is_file())?;
    Some(first)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_traversal() {
        assert!(safe_rel_path("../evil.wasm").is_err());
        assert!(safe_rel_path("bin/../../evil.wasm").is_err());
        assert!(safe_rel_path("C:/evil.wasm").is_err());
        assert!(safe_rel_path("/etc/passwd").is_err());
        // 反斜杠会被规整成正斜杠，不允许逃逸
        assert_eq!(
            safe_rel_path("bin\\evil.wasm").unwrap(),
            PathBuf::from("bin").join("evil.wasm")
        );
    }

    #[test]
    fn accepts_normal() {
        assert_eq!(
            safe_rel_path("bin/plugin.wasm").unwrap(),
            PathBuf::from("bin").join("plugin.wasm")
        );
        assert_eq!(
            safe_rel_path("./manifest.toml").unwrap(),
            PathBuf::from("manifest.toml")
        );
    }
}
