use gpui_kit::component::{
    button::{Button, ButtonVariants as _},
    label::Label,
};
use gpui_kit::*;

struct Hello;

impl Render for Hello {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
            .flex()
            .flex_col()
            .size_full()
            .items_center()
            .justify_center()
            .gap_3()
            .bg(rgb(0x111116))
            .child(Label::new("ML Player GPUI"))
            .child(
                Button::new("hello")
                    .primary()
                    .label("构建成功")
                    .on_click(|_, _, _| println!("ok")),
            )
    }
}

fn main() {
    application()
        .with_assets(assets::Assets)
        .run(|cx| {
            init(cx);
            open_window(WindowOptions::default(), cx, |_, cx| cx.new(|_| Hello))
                .expect("failed to open window");
        });
}
