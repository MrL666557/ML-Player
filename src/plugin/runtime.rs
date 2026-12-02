// wasmtime 运行时：共享 Engine、每插件一个 worker 线程、内存配额与 epoch 超时

use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex, Weak};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use wasmtime::component::{Component, Instance, Linker, Val};
use wasmtime::{Config, Engine, Store};

use crate::plugin::bindings;
use crate::plugin::host::{HostCtx, PluginState};

/// 单次调用允许的 epoch 数：看门狗 10ms 推进一次，约等于 2 秒
const EPOCH_TICKS: u64 = 200;
/// keep_alive=false 的插件闲置 300s 后回收实例
const IDLE_TIMEOUT: Duration = Duration::from_secs(300);
/// 每个插件的事件队列容量，满了直接丢弃，避免慢插件拖垮宿主
pub const QUEUE_CAPACITY: usize = 128;
const EXPORT_INTERFACE: &str = "ml:plugin/plugin-api@0.1.0";
const PROVIDER_INTERFACE: &str = "ml:plugin/music-provider@0.1.0";
const INIT_TIMEOUT: Duration = Duration::from_secs(10);
const CALL_TIMEOUT: Duration = Duration::from_secs(30);
/// 音乐源调用可能连续发起多次网络请求，放宽 CPU 时限与等待时间
const PROVIDER_EPOCH_TICKS: u64 = 6000;
const PROVIDER_TIMEOUT: Duration = Duration::from_secs(70);

pub enum RuntimeCmd {
    Start {
        reply: mpsc::Sender<Result<(), String>>,
    },
    Event {
        topic: String,
        payload: String,
    },
    FormChange {
        form_id: String,
        values: String,
        reply: mpsc::Sender<Result<(), String>>,
    },
    ProviderCall {
        op: String,
        payload: String,
        reply: mpsc::Sender<Result<String, String>>,
    },
    Stop {
        reply: mpsc::Sender<()>,
    },
}

type ErrorSink = Arc<dyn Fn(String) + Send + Sync>;

/// 共享 Engine 缓存。这里只存 Weak：最后一个插件 runtime（worker 线程）退出后，
/// Engine 和 epoch 看门狗线程会一起释放，没插件时不再常驻 WASM 沙箱和 10ms 定时器。
static ENGINE_CACHE: Mutex<Option<Weak<Engine>>> = Mutex::new(None);

/// 懒加载共享 Engine + 看门狗线程；无引用时自动回收，下次有插件再重建
pub fn engine() -> Result<Arc<Engine>, String> {
    let mut slot = ENGINE_CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(weak) = slot.as_ref() {
        if let Some(engine) = weak.upgrade() {
            return Ok(engine);
        }
    }
    let mut config = Config::new();
    config.epoch_interruption(true);
    let engine = Arc::new(Engine::new(&config).map_err(|e| format!("wasmtime 初始化失败: {e}"))?);
    let weak = Arc::downgrade(&engine);
    let watchdog_ref = weak.clone();
    thread::Builder::new()
        .name("ml-plugin-epoch".into())
        .spawn(move || loop {
            thread::sleep(Duration::from_millis(10));
            match watchdog_ref.upgrade() {
                Some(engine) => engine.increment_epoch(),
                None => break, // 所有插件都已停止，沙箱回收
            }
        })
        .map_err(|e| format!("启动 epoch 看门狗失败: {e}"))?;
    *slot = Some(weak);
    Ok(engine)
}

/// 安装阶段预编译，坏 wasm 在安装时就报错
pub fn validate_wasm(path: &Path) -> Result<(), String> {
    let engine = engine()?;
    let bytes = std::fs::read(path).map_err(|e| format!("读取 WASM 失败: {e}"))?;
    Component::new(engine.as_ref(), &bytes).map_err(|e| format!("WASM 组件无效: {e}"))?;
    Ok(())
}

pub struct PluginRuntime {
    tx: SyncSender<RuntimeCmd>,
    handle: Mutex<Option<JoinHandle<()>>>,
}

impl PluginRuntime {
    pub fn start(
        ctx: Arc<HostCtx>,
        wasm_path: PathBuf,
        keep_alive: bool,
        on_error: ErrorSink,
    ) -> Result<PluginRuntime, String> {
        let engine = engine()?;
        let (tx, rx) = mpsc::sync_channel(QUEUE_CAPACITY);
        let worker = Worker {
            engine,
            ctx,
            wasm_path,
            keep_alive,
            on_error,
            store: None,
            instance: None,
            last_active: Instant::now(),
        };
        let plugin_id = worker.ctx.plugin_id.clone();
        let handle = thread::Builder::new()
            .name(format!("ml-plugin-{plugin_id}"))
            .spawn(move || worker.run(rx))
            .map_err(|e| format!("创建插件线程失败: {e}"))?;
        let runtime = PluginRuntime {
            tx,
            handle: Mutex::new(Some(handle)),
        };
        match runtime.request(|reply| RuntimeCmd::Start { reply }, INIT_TIMEOUT) {
            Ok(result) => result.map(|_| runtime),
            Err(e) => Err(e),
        }
    }

    fn request(
        &self,
        make: impl FnOnce(mpsc::Sender<Result<(), String>>) -> RuntimeCmd,
        timeout: Duration,
    ) -> Result<Result<(), String>, String> {
        let (reply, rx) = mpsc::channel();
        self.tx
            .send(make(reply))
            .map_err(|_| "插件线程已退出".to_string())?;
        match rx.recv_timeout(timeout) {
            Ok(result) => Ok(result),
            Err(RecvTimeoutError::Timeout) => Err("插件调用超时".into()),
            Err(RecvTimeoutError::Disconnected) => Err("插件线程已退出".into()),
        }
    }

    pub fn form_change(&self, form_id: &str, values: &str) -> Result<(), String> {
        let form_id = form_id.to_string();
        let values = values.to_string();
        self.request(
            move |reply| RuntimeCmd::FormChange {
                form_id,
                values,
                reply,
            },
            CALL_TIMEOUT,
        )?
    }

    /// 调用音乐源插件的 music-provider.call，返回插件给出的 JSON 字符串
    pub fn provider_call(&self, op: &str, payload: &str) -> Result<String, String> {
        let (reply, rx) = mpsc::channel();
        self.tx
            .send(RuntimeCmd::ProviderCall {
                op: op.to_string(),
                payload: payload.to_string(),
                reply,
            })
            .map_err(|_| "插件线程已退出".to_string())?;
        match rx.recv_timeout(PROVIDER_TIMEOUT) {
            Ok(result) => result,
            Err(RecvTimeoutError::Timeout) => Err("插件调用超时".into()),
            Err(RecvTimeoutError::Disconnected) => Err("插件线程已退出".into()),
        }
    }

    pub fn send_event(&self, topic: &str, payload: &str) {
        let cmd = RuntimeCmd::Event {
            topic: topic.to_string(),
            payload: payload.to_string(),
        };
        let _ = self.tx.try_send(cmd);
    }

    pub fn stop(&self) {
        let (reply, rx) = mpsc::channel();
        if self.tx.send(RuntimeCmd::Stop { reply }).is_ok() {
            let _ = rx.recv_timeout(Duration::from_secs(10));
        }
        if let Some(handle) = self
            .handle
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            let _ = handle.join();
        }
    }
}

impl Drop for PluginRuntime {
    fn drop(&mut self) {
        let (reply, _rx) = mpsc::channel();
        let _ = self.tx.send(RuntimeCmd::Stop { reply });
        if let Some(handle) = self
            .handle
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            let _ = handle.join();
        }
    }
}

struct Worker {
    engine: Arc<Engine>,
    ctx: Arc<HostCtx>,
    wasm_path: PathBuf,
    keep_alive: bool,
    on_error: ErrorSink,
    store: Option<Store<PluginState>>,
    instance: Option<Instance>,
    last_active: Instant,
}

impl Worker {
    fn run(mut self, rx: Receiver<RuntimeCmd>) {
        loop {
            let wait = if self.keep_alive {
                Duration::from_secs(3600)
            } else {
                IDLE_TIMEOUT
            };
            match rx.recv_timeout(wait) {
                Ok(cmd) => {
                    if self.handle(cmd) {
                        break;
                    }
                }
                Err(RecvTimeoutError::Timeout) => {
                    if !self.keep_alive && self.last_active.elapsed() >= IDLE_TIMEOUT {
                        self.drop_instance();
                    }
                }
                Err(RecvTimeoutError::Disconnected) => break,
            }
        }
        self.drop_instance();
    }

    /// 返回 true 表示 worker 需要退出
    fn handle(&mut self, cmd: RuntimeCmd) -> bool {
        match cmd {
            RuntimeCmd::Start { reply } => {
                let _ = reply.send(self.ensure_instance());
            }
            RuntimeCmd::Event { topic, payload } => {
                let result = self
                    .ensure_instance()
                    .and_then(|_| self.call("on-event", vec![Val::String(topic.clone()), Val::String(payload)]));
                if let Err(e) = result {
                    self.report_error(&format!("处理事件 {topic} 失败: {e}"));
                    self.drop_instance();
                }
            }
            RuntimeCmd::FormChange {
                form_id,
                values,
                reply,
            } => {
                let result = self.ensure_instance().and_then(|_| {
                    self.call(
                        "on-form-change",
                        vec![Val::String(form_id.clone()), Val::String(values)],
                    )
                });
                if let Err(e) = &result {
                    self.report_error(&format!("处理设置变更失败: {e}"));
                }
                let _ = reply.send(result);
            }
            RuntimeCmd::ProviderCall {
                op,
                payload,
                reply,
            } => {
                let result = self.ensure_instance().and_then(|_| {
                    self.call_string(
                        PROVIDER_INTERFACE,
                        "call",
                        vec![Val::String(op.clone()), Val::String(payload)],
                        PROVIDER_EPOCH_TICKS,
                    )
                });
                if let Err(e) = &result {
                    self.report_error(&format!("音乐源调用 {op} 失败: {e}"));
                }
                let _ = reply.send(result);
            }
            RuntimeCmd::Stop { reply } => {
                let _ = reply.send(());
                return true;
            }
        }
        false
    }

    fn report_error(&self, message: &str) {
        (self.on_error)(message.to_string());
    }

    fn ensure_instance(&mut self) -> Result<(), String> {
        if self.instance.is_some() {
            self.last_active = Instant::now();
            return Ok(());
        }
        let bytes = std::fs::read(&self.wasm_path).map_err(|e| format!("读取 WASM 失败: {e}"))?;
        let component = Component::new(self.engine.as_ref(), &bytes)
            .map_err(|e| format!("WASM 组件加载失败: {e}"))?;
        let mut linker: Linker<PluginState> = Linker::new(self.engine.as_ref());
        wasmtime_wasi::p2::add_to_linker_sync(&mut linker)
            .map_err(|e| format!("WASI 接口链接失败: {e}"))?;
        bindings::PluginHost::add_to_linker::<
            PluginState,
            wasmtime::component::HasSelf<PluginState>,
        >(&mut linker, |state: &mut PluginState| state)
        .map_err(|e| format!("宿主接口链接失败: {e}"))?;
        let state = PluginState::new(self.ctx.clone());
        let mut store = Store::new(self.engine.as_ref(), state);
        store.limiter(|s| &mut s.limits);
        store.set_epoch_deadline(EPOCH_TICKS);
        let instance = linker
            .instantiate(&mut store, &component)
            .map_err(|e| format!("插件实例化失败: {e}"))?;
        self.store = Some(store);
        self.instance = Some(instance);

        if let Err(e) = self.call("init", vec![]) {
            self.drop_instance();
            return Err(format!("插件 init 失败: {e}"));
        }
        self.last_active = Instant::now();
        Ok(())
    }

    fn drop_instance(&mut self) {
        self.instance = None;
        self.store = None;
    }

    fn call(&mut self, name: &str, params: Vec<Val>) -> Result<(), String> {
        self.invoke(EXPORT_INTERFACE, name, params, EPOCH_TICKS)
            .map(|_| ())
    }

    fn call_string(
        &mut self,
        interface: &str,
        name: &str,
        params: Vec<Val>,
        ticks: u64,
    ) -> Result<String, String> {
        match self.invoke(interface, name, params, ticks)? {
            Some(Val::String(text)) => Ok(text),
            _ => Err(format!("{name} 没有返回字符串")),
        }
    }

    /// 调用组件导出函数，返回 Ok 分支携带的值（result 无值时返回 None）
    fn invoke(
        &mut self,
        interface: &str,
        name: &str,
        params: Vec<Val>,
        ticks: u64,
    ) -> Result<Option<Val>, String> {
        let (store, instance) = match (self.store.as_mut(), self.instance.as_ref()) {
            (Some(store), Some(instance)) => (store, instance),
            _ => return Err("插件实例不可用".into()),
        };
        store.set_epoch_deadline(ticks);
        let iface = match instance.get_export_index(&mut *store, None, interface) {
            Some(index) => index,
            None => return Err(format!("插件缺少 {interface} 导出")),
        };
        let func_index = match instance.get_export_index(&mut *store, Some(&iface), name) {
            Some(index) => index,
            None => return Err(format!("插件缺少 {name} 导出")),
        };
        let func = match instance.get_func(&mut *store, func_index) {
            Some(func) => func,
            None => return Err(format!("{name} 不是可调用的组件函数")),
        };
        let mut results = vec![Val::Bool(false)];
        func.call(&mut *store, &params, &mut results)
            .map_err(|e| format!("{e}"))?;
        match results.into_iter().next() {
            None | Some(Val::Result(Ok(None))) => Ok(None),
            Some(Val::Result(Ok(Some(value)))) => Ok(Some(*value)),
            Some(Val::Result(Err(None))) => Err("插件返回错误".into()),
            Some(Val::Result(Err(Some(value)))) => match value.as_ref() {
                Val::String(text) => Err(text.clone()),
                other => Err(format!("{other:?}")),
            },
            Some(other) => Err(format!("返回值异常: {other:?}")),
        }
    }
}
