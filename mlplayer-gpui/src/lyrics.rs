#[derive(Clone, Debug, Default)]
pub struct LyricLine {
    pub time: f64,
    pub text: String,
}

#[derive(Clone, Debug, Default)]
pub struct Lyrics {
    pub lines: Vec<LyricLine>,
}

impl Lyrics {
    pub fn parse(raw: &str) -> Self {
        let mut lines = Vec::new();
        let mut offset = 0.0;
        for raw_line in raw.lines() {
            let line = raw_line.trim();
            if line.is_empty() {
                continue;
            }
            let mut times = Vec::new();
            let mut rest = line;
            while rest.starts_with('[') {
                let Some(end) = rest.find(']') else {
                    break;
                };
                let tag = &rest[1..end];
                if let Some(value) = tag.strip_prefix("offset:") {
                    offset = value.trim().parse::<f64>().unwrap_or(0.0) / 1000.0;
                } else if let Some(time) = parse_time_tag(tag) {
                    times.push(time);
                }
                rest = &rest[end + 1..];
            }
            let text = rest.trim();
            if text.is_empty() {
                continue;
            }
            for time in times {
                lines.push(LyricLine {
                    time: (time + offset).max(0.0),
                    text: text.to_string(),
                });
            }
        }
        lines.sort_by(|a, b| a.time.partial_cmp(&b.time).unwrap_or(std::cmp::Ordering::Equal));
        lines.dedup_by(|a, b| (a.time - b.time).abs() < 0.01 && a.text == b.text);
        Self { lines }
    }

    pub fn is_empty(&self) -> bool {
        self.lines.is_empty()
    }

    pub fn index_at(&self, seconds: f64) -> Option<usize> {
        if self.lines.is_empty() {
            return None;
        }
        let index = self.lines.partition_point(|line| line.time <= seconds + 0.02);
        index.checked_sub(1)
    }

    pub fn text_at(&self, seconds: f64) -> &str {
        self.index_at(seconds)
            .and_then(|index| self.lines.get(index))
            .map(|line| line.text.as_str())
            .unwrap_or("")
    }
}

fn parse_time_tag(tag: &str) -> Option<f64> {
    let (minutes, rest) = tag.split_once(':')?;
    let minutes = minutes.trim().parse::<f64>().ok()?;
    let seconds = rest.trim().replace(',', ".");
    let seconds = seconds.parse::<f64>().ok()?;
    Some(minutes * 60.0 + seconds)
}
