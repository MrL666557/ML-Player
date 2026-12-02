// WASM 插件系统：manifest + wasmtime 组件运行时 + 权限 + 事件总线 + 声明式 UI
//
// 插件包结构：manifest.toml / plugin.wasm / icon.png(可选) / bin/(本轮不执行)

pub mod bus;
pub mod commands;
pub mod host;
pub mod log;
pub mod manager;
pub mod manifest;
pub mod runtime;
pub mod settings;
pub mod ui_state;
pub mod zip;

/// 由 wit/plugin.wit 生成的宿主侧绑定（只有 import host-api）
pub mod bindings {
    wasmtime::component::bindgen!({
        path: "wit/plugin.wit",
        world: "plugin-host",
    });
}

pub use manager::init;
