// 插件 UI 状态：主题（CSS 变量 + 样式）与声明式设置表单缓存

use std::collections::{BTreeMap, HashMap};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;

const MAX_THEME_JSON: usize = 96 * 1024;
const MAX_THEME_CSS: usize = 64 * 1024;
const MAX_FORM_JSON: usize = 32 * 1024;
const MAX_FORM_FIELDS: usize = 40;

/// 主题数据：变量名必须形如 --accent，css 禁止外部资源引用
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Theme {
    #[serde(default)]
    pub vars: BTreeMap<String, String>,
    #[serde(default)]
    pub css: String,
}

#[derive(Default)]
pub struct UiState {
    themes: Mutex<HashMap<String, Theme>>,
    forms: Mutex<HashMap<String, BTreeMap<String, Value>>>,
}

impl UiState {
    pub fn set_theme(&self, plugin_id: &str, theme: Theme) {
        self.themes
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(plugin_id.to_string(), theme);
    }

    pub fn clear_theme(&self, plugin_id: &str) {
        self.themes
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(plugin_id);
    }

    pub fn theme(&self, plugin_id: &str) -> Option<Theme> {
        self.themes
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(plugin_id)
            .cloned()
    }

    pub fn set_form(&self, plugin_id: &str, form_id: &str, schema: Value) {
        self.forms
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(plugin_id.to_string())
            .or_default()
            .insert(form_id.to_string(), schema);
    }

    pub fn forms(&self, plugin_id: &str) -> BTreeMap<String, Value> {
        self.forms
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(plugin_id)
            .cloned()
            .unwrap_or_default()
    }

    pub fn clear_plugin(&self, plugin_id: &str) {
        self.themes
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(plugin_id);
        self.forms
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(plugin_id);
    }

    /// 是否有可供前端展示的主题或设置表单
    pub fn has_ui(&self, plugin_id: &str) -> bool {
        self.theme(plugin_id).is_some() || !self.forms(plugin_id).is_empty()
    }
}

/// 解析并校验主题 JSON，拒绝 @import / url( 等外部资源引用
pub fn parse_theme(json: &str) -> Result<Theme, String> {
    if json.len() > MAX_THEME_JSON {
        return Err("主题数据超过 96KB".into());
    }
    let value: Value =
        serde_json::from_str(json).map_err(|e| format!("主题 JSON 解析失败: {e}"))?;
    let obj = value.as_object().ok_or("主题必须是 JSON 对象")?;
    let mut theme = Theme::default();
    if let Some(vars) = obj.get("vars") {
        let vars = vars.as_object().ok_or("主题 vars 必须是对象")?;
        if vars.len() > 128 {
            return Err("主题变量过多".into());
        }
        for (key, value) in vars {
            if !is_css_var_name(key) {
                return Err(format!("主题变量名非法：{key}"));
            }
            let text = value.as_str().ok_or("主题变量值必须是字符串")?;
            if text.len() > 512 {
                return Err(format!("主题变量 {key} 的值过长"));
            }
            theme.vars.insert(key.clone(), text.to_string());
        }
    }
    if let Some(css) = obj.get("css") {
        let css = css.as_str().ok_or("主题 css 必须是字符串")?;
        theme.css = sanitize_css(css)?;
    }
    Ok(theme)
}

/// 解析并校验声明式表单 JSON
pub fn parse_form(json: &str) -> Result<Value, String> {
    if json.len() > MAX_FORM_JSON {
        return Err("表单数据超过 32KB".into());
    }
    let value: Value =
        serde_json::from_str(json).map_err(|e| format!("表单 JSON 解析失败: {e}"))?;
    let obj = value.as_object().ok_or("表单必须是 JSON 对象")?;
    if let Some(fields) = obj.get("fields") {
        let fields = fields.as_array().ok_or("表单 fields 必须是数组")?;
        if fields.len() > MAX_FORM_FIELDS {
            return Err("表单字段过多".into());
        }
        for field in fields {
            let field = field.as_object().ok_or("表单字段必须是对象")?;
            let key = field.get("key").and_then(|v| v.as_str()).unwrap_or("");
            if key.is_empty() || key.len() > 64 {
                return Err("表单字段缺少合法 key".into());
            }
            let kind = field.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if !matches!(
                kind,
                "text" | "number" | "range" | "switch" | "select" | "color" | "textarea" | "password"
            ) {
                return Err(format!("表单字段 {key} 的类型不支持：{kind}"));
            }
        }
    }
    Ok(value)
}

fn is_css_var_name(name: &str) -> bool {
    if !name.starts_with("--") || name.len() < 3 || name.len() > 64 {
        return false;
    }
    name[2..]
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
}

fn sanitize_css(css: &str) -> Result<String, String> {
    if css.len() > MAX_THEME_CSS {
        return Err("主题 css 超过 64KB".into());
    }
    let lower = css.to_ascii_lowercase();
    for banned in [
        "@import",
        "url(",
        "expression(",
        "javascript:",
        "</style",
        "behavior:",
    ] {
        if lower.contains(banned) {
            return Err(format!("主题 css 不允许包含 {banned}"));
        }
    }
    Ok(css.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn theme_accepts_vars_and_css() {
        let theme = parse_theme(r##"{"vars":{"--accent":"#ff0055"},"css":".x{color:var(--accent)}"}"##)
            .unwrap();
        assert_eq!(theme.vars.get("--accent").unwrap(), "#ff0055");
        assert!(theme.css.contains("--accent"));
    }

    #[test]
    fn theme_rejects_external_resources() {
        assert!(parse_theme(r#"{"css":"@import url(x.css)"}"#).is_err());
        assert!(parse_theme(r#"{"css":"a{background:url(x.png)}"}"#).is_err());
        assert!(parse_theme(r#"{"vars":{"accent":"red"}}"#).is_err());
        assert!(parse_theme(r#"{"vars":{"--accent":1}}"#).is_err());
    }

    #[test]
    fn form_validation() {
        let ok = parse_form(r#"{"title":"T","fields":[{"key":"a","type":"text"}]}"#);
        assert!(ok.is_ok());
        assert!(parse_form(r#"{"fields":[{"key":"a","type":"weird"}]}"#).is_err());
        assert!(parse_form(r#"{"fields":[{"type":"text"}]}"#).is_err());
        assert!(parse_form("[]").is_err());
    }
}
