// 网易云扩展详情：专辑 / 歌手 / 歌单 / 用户 / 发现 / 评论 / 相似歌曲
// 全部使用 .modal.settings-modal 结构，基础样式来自 styles.css，
// 差异样式由 film / poster 主题的 body[data-ui="..."] 规则补充，
// 外部样式插件只要沿用同一套 CSS 变量即可自动适配。

const esc = (value) =>
    String(value ?? "").replace(/[&<>"']/g, (ch) => {
        switch (ch) {
            case "&":
                return "&amp;";
            case "<":
                return "&lt;";
            case ">":
                return "&gt;";
            case '"':
                return "&quot;";
            default:
                return "&#39;";
        }
    });

const ctx = {
    invoke: null,
    tip: () => {},
    getCookie: () => "",
    playSongFromList: () => {},
    doSearch: () => {},
    openMv: null,
    getCurrentSong: () => null,
    confirm: null,
};

const NAVS = {
    discover: [
        ["new", "新歌速递"],
        ["mv", "推荐 MV"],
        ["private", "独家放送"],
        ["hot", "热搜榜"],
        ["high", "精品歌单"],
        ["cate", "歌单分类"],
    ],
    album: [["info", "专辑信息"]],
    artist: [
        ["songs", "热门作品"],
        ["albums", "专辑"],
        ["desc", "歌手简介"],
        ["similar", "相似歌手"],
    ],
    playlist: [
        ["info", "歌单信息"],
        ["comments", "评论"],
        ["fans", "收藏者"],
    ],
    user: [
        ["record", "听歌排行"],
        ["cloud", "云盘"],
        ["playlists", "歌单"],
        ["follows", "关注"],
        ["followeds", "粉丝"],
    ],
    song: [
        ["similar", "相似歌曲"],
        ["comments", "评论"],
    ],
    comments: [["comments", "评论"]],
};

const PAGE_TITLES = {
    discover: "发现音乐",
    album: "专辑",
    artist: "歌手",
    playlist: "歌单",
    user: "用户",
    song: "歌曲",
    comments: "评论",
};

let els = null;
let stack = [];
let view = { kind: "discover", id: "", sub: "new", recordKind: 1, cat: "" };
let token = 0;
let listSeq = 0;
let listStore = new Map();
let artistCache = new Map();
let meCache = null;

function invokeJSON(cmd, args = {}) {
    if (!ctx.invoke) return Promise.reject(new Error("Tauri invoke 未初始化"));
    return ctx.invoke(cmd, args).then((raw) => (raw ? JSON.parse(raw) : null));
}

function fmtTime(ms) {
    const total = Math.max(0, Math.round(Number(ms) / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
}

function fmtDate(ms) {
    if (!ms) return "";
    const d = new Date(Number(ms));
    if (Number.isNaN(d.getTime())) return "";
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
        d.getDate(),
    ).padStart(2, "0")}`;
}

function fmtCount(n) {
    const num = Number(n) || 0;
    if (num >= 100000000) return `${(num / 100000000).toFixed(1)} 亿`;
    if (num >= 10000) return `${(num / 10000).toFixed(1)} 万`;
    return String(num);
}

function regList(songs) {
    const key = `l${++listSeq}`;
    listStore.set(key, Array.isArray(songs) ? songs : []);
    return key;
}

function pic(url) {
    const value = String(url || "");
    if (!value) return "";
    return value.replace("http://", "https://");
}

function songExtraText(song) {
    const bits = [];
    if (song.playCount) bits.push(`播放 ${fmtCount(song.playCount)}`);
    if (song.score) bits.push(`得分 ${song.score}`);
    if (song.dt || song.duration) bits.push(fmtTime(song.dt || song.duration * 1000));
    return bits.join(" · ");
}

function songRowsHtml(songs, { numbered = false } = {}) {
    if (!Array.isArray(songs) || !songs.length) {
        return `<div class="ne-empty">暂无歌曲</div>`;
    }
    const key = regList(songs);
    return `<div class="ne-list">${songs
        .map((song, i) => {
            const name = song.name || "未知歌曲";
            const artist = song.artist || "";
            const album = song.album || "";
            const extra = songExtraText(song);
            return `
      <div class="ne-row">
        <button class="ne-row-play" data-act="play" data-list="${key}" data-index="${i}" title="播放">
          ${numbered ? i + 1 : "▶"}
        </button>
        <div class="ne-row-main">
          <div class="ne-row-name">${esc(name)}</div>
          <div class="ne-row-sub">${esc([artist, album].filter(Boolean).join(" · "))}</div>
        </div>
        <div class="ne-row-meta">${esc(extra)}</div>
      </div>`;
        })
        .join("")}</div>`;
}

function cardGridHtml(items, mapper) {
    if (!Array.isArray(items) || !items.length) {
        return `<div class="ne-empty">暂无内容</div>`;
    }
    return `<div class="ne-grid">${items.map(mapper).join("")}</div>`;
}

function heroHtml({ cover, title, tags = [], sub = "", actions = "" }) {
    return `
    <div class="ne-hero">
      ${cover ? `<img class="ne-hero-pic" src="${esc(pic(cover))}" alt="" loading="lazy" />` : `<div class="ne-hero-pic"></div>`}
      <div class="ne-hero-text">
        <div class="ne-hero-name">${esc(title)}</div>
        ${tags.length ? `<div class="ne-hero-tags">${tags.map((t) => `<span class="ne-tag">${esc(t)}</span>`).join("")}</div>` : ""}
        ${sub ? `<div class="ne-hero-sub">${esc(sub)}</div>` : ""}
        ${actions ? `<div class="ne-actions">${actions}</div>` : ""}
      </div>
    </div>`;
}

function sectionHtml(title, content, extra = "") {
    if (!content) return "";
    return `<div class="ne-section"><div class="ne-section-head"><span>${esc(title)}</span>${extra}</div>${content}</div>`;
}

function loadingHtml(text = "正在加载…") {
    return `<div class="ne-empty">${esc(text)}</div>`;
}

function errorHtml(text) {
    return `<div class="ne-empty">${esc(text || "加载失败")}</div>`;
}

function threadIdFor(kind, id) {
    switch (kind) {
        case "playlist":
            return `A_PL_0_${id}`;
        case "album":
            return `R_AL_0_${id}`;
        case "artist":
            return `R_AT_0_${id}`;
        default:
            return `R_SO_4_${id}`;
    }
}

function commentItemHtml(item) {
    return `
    <div class="ne-comment">
      <img class="ne-comment-avatar" src="${esc(item.avatar || "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E")}" alt="" loading="lazy" />
      <div class="ne-comment-main">
        <div class="ne-comment-head">
          <span class="ne-comment-user">${esc(item.user || "网易云用户")}</span>
          <span class="ne-comment-time">${esc(fmtDate(item.time))}</span>
        </div>
        <div class="ne-comment-text">${esc(item.content || "")}</div>
        <button class="ne-comment-like" data-act="like-comment" data-thread="${esc(
            item.threadId || "",
        )}" data-cid="${item.commentId || 0}" data-liked="${item.liked ? "1" : "0"}">
          赞 ${Number(item.likedCount) || 0}
        </button>
      </div>
    </div>`;
}

function commentsBlockHtml(data, threadId, { showForm = true } = {}) {
    const comments = (data?.comments || []).map((c) => ({ ...c, threadId }));
    const list = comments.length
        ? `<div class="ne-comments">${comments.map(commentItemHtml).join("")}</div>`
        : `<div class="ne-empty">暂无评论</div>`;
    const form =
        showForm && ctx.getCookie()
            ? `<div class="ne-comment-form">
                 <textarea class="ne-textarea" id="ne-comment-input" placeholder="说点什么…" maxlength="140"></textarea>
                 <div class="ne-comment-form-foot">
                   <span class="ne-hint">共 ${Number(data?.total) || 0} 条评论</span>
                   <button class="primary-btn" data-act="post-comment" data-thread="${esc(threadId)}">发表评论</button>
                 </div>
               </div>`
            : "";
    const more = data?.more
        ? `<div class="ne-more"><button class="ghost-btn" data-act="more-comments" data-thread="${esc(
              threadId,
          )}" data-offset="${Number(data?.nextOffset) || 0}">加载更多</button></div>`
        : "";
    return `${form}${list}${more}`;
}

// ================= 页面数据加载 =================

async function getArtistDetail(id) {
    const key = String(id);
    if (artistCache.has(key)) return artistCache.get(key);
    const detail = await invokeJSON("netease_artist_detail", { id: key });
    artistCache.set(key, detail);
    return detail;
}

async function getMe() {
    if (meCache) return meCache;
    const cookie = ctx.getCookie();
    if (!cookie) return null;
    try {
        meCache = await invokeJSON("netease_user_detail", { cookie });
        return meCache;
    } catch (_) {
        return null;
    }
}

async function bodyHtmlFor(current) {
    switch (current.kind) {
        case "discover":
            return discoverBody(current);
        case "album":
            return albumBody(current);
        case "artist":
            return artistBody(current);
        case "playlist":
            return playlistBody(current);
        case "user":
            return userBody(current);
        case "song":
            return songBody(current);
        case "comments":
            return commentsBody(current);
        default:
            return emptyBody("暂不支持该页面");
    }
}

function emptyBody(text) {
    return `<div class="ne-empty">${esc(text)}</div>`;
}

async function discoverBody(current) {
    switch (current.sub) {
        case "mv": {
            const list = await invokeJSON("netease_personalized_mv", { limit: 24 });
            return cardGridHtml(list, (m) => `
              <button class="ne-card" data-act="mv" data-id="${m.id || 0}"
                data-name="${esc(m.name)}" data-artist="${esc(m.artist)}" data-pic="${esc(m.pic)}">
                <img class="ne-card-pic" src="${esc(m.pic)}" alt="" loading="lazy" />
                <div class="ne-card-name">${esc(m.name)}</div>
                <div class="ne-card-sub">${esc(m.artist)} · ${fmtCount(m.playCount)} 次播放</div>
              </button>`);
        }
        case "private": {
            const list = await invokeJSON("netease_private_content", { limit: 18 });
            return cardGridHtml(list, (m) => `
              <div class="ne-card is-static">
                <img class="ne-card-pic" src="${esc(m.pic)}" alt="" loading="lazy" />
                <div class="ne-card-name">${esc(m.name)}</div>
                <div class="ne-card-sub">${esc(m.artist || "独家放送")}</div>
              </div>`);
        }
        case "hot": {
            const list = await invokeJSON("netease_search_hot", {});
            if (!Array.isArray(list) || !list.length) return emptyBody("暂时拿不到热搜榜");
            return `<div class="ne-hot-list">${list
                .map(
                    (item, i) => `
              <button class="ne-hot-item" data-act="search-word" data-word="${esc(item.word)}">
                <span class="ne-hot-rank${i < 3 ? " is-top" : ""}">${i + 1}</span>
                <span class="ne-hot-word">${esc(item.word)}</span>
                <span class="ne-hot-score">${fmtCount(item.score)}</span>
              </button>`,
                )
                .join("")}</div>`;
        }
        case "high": {
            const data = await invokeJSON("netease_playlist_highquality", {
                cat: current.cat || "",
                limit: 30,
            });
            const head = current.cat
                ? `<div class="ne-chips"><span class="ne-chip is-on">${esc(current.cat)}</span>
                   <button class="ne-chip" data-act="clear-cat">全部分类</button></div>`
                : "";
            return head + playlistCardGrid(data?.playlists);
        }
        case "cate": {
            const groups = await invokeJSON("netease_playlist_catalogue", {});
            if (!Array.isArray(groups) || !groups.length) return emptyBody("暂无歌单分类");
            return groups
                .map(
                    (g) => `
              <div class="ne-section">
                <div class="ne-section-head"><span>${esc(g.name)}</span></div>
                <div class="ne-chips">${(g.categories || [])
                    .map(
                        (c) =>
                            `<button class="ne-chip" data-act="cate" data-name="${esc(c)}">${esc(
                                c,
                            )}</button>`,
                    )
                    .join("")}</div>
              </div>`,
                )
                .join("");
        }
        default: {
            const songs = await invokeJSON("netease_new_songs", { limit: 30 });
            return sectionHtml("新歌速递", songRowsHtml(songs));
        }
    }
}

function playlistCardGrid(playlists, { collect = false } = {}) {
    return cardGridHtml(playlists, (p) => {
        const inner = `
        <img class="ne-card-pic" src="${esc(p.pic)}" alt="" loading="lazy" />
        <div class="ne-card-name">${esc(p.name)}</div>
        <div class="ne-card-sub">${esc(p.creator?.name || "")} · ${fmtCount(p.playCount)} 次播放</div>`;
        if (!collect) {
            return `<button class="ne-card" data-act="playlist" data-id="${p.id || 0}">${inner}</button>`;
        }
        // 用户歌单卡片直接给收藏入口，不用先进详情
        return `<div class="ne-card ne-card-wrap">
          <button class="ne-card-main" data-act="playlist" data-id="${p.id || 0}">${inner}</button>
          <button class="ne-card-collect" data-act="sub-playlist" data-id="${p.id || 0}" data-t="1" data-compact="1">收藏</button>
        </div>`;
    });
}

async function albumBody(current) {
    const detail = await invokeJSON("netease_album_detail", { id: String(current.id) });
    if (!detail) return emptyBody("专辑不存在");
    const songs = detail.songs || [];
    const key = regList(songs);
    const actions = `
      <button class="primary-btn" data-act="play-all" data-list="${key}">播放全部</button>
      <button class="ghost-btn" data-act="sub-album" data-id="${detail.id}" data-t="${detail.subscribed ? "0" : "1"}">
        ${detail.subscribed ? "取消收藏" : "收藏专辑"}
      </button>
      ${detail.artist?.id ? `<button class="ghost-btn" data-act="artist" data-id="${detail.artist.id}">查看歌手</button>` : ""}`;
    const hero = heroHtml({
        cover: detail.pic,
        title: detail.name,
        tags: [detail.artist?.name, detail.company, detail.type].filter(Boolean),
        sub: `发行 ${fmtDate(detail.publishTime) || "未知"} · ${detail.size || songs.length} 首`,
        actions,
    });
    const desc = detail.description
        ? sectionHtml("专辑简介", `<p class="ne-desc">${esc(detail.description)}</p>`)
        : "";
    return `${hero}${desc}${sectionHtml("专辑曲目", songRowsHtml(songs, { numbered: true }))}`;
}

async function artistBody(current) {
    const [detail, songs] = await Promise.all([
        getArtistDetail(current.id),
        current.sub === "songs"
            ? invokeJSON("netease_artist_songs", { id: String(current.id), limit: 100, offset: 0 })
            : Promise.resolve(null),
    ]);
    if (!detail) return emptyBody("歌手不存在");
    const followedKey = `artist-sub-${detail.id}`;
    const actions = `
      <button class="ghost-btn" data-act="sub-artist" data-id="${detail.id}" data-t="1" data-key="${followedKey}">收藏歌手</button>
      <button class="ghost-btn" data-act="comments" data-thread="${threadIdFor("artist", detail.id)}" data-title="${esc(detail.name)}">查看评论</button>`;
    const hero = heroHtml({
        cover: detail.avatar,
        title: detail.name,
        tags: detail.alias || [],
        sub: `单曲 ${detail.musicSize || 0} 首 · 专辑 ${detail.albumSize || 0} 张`,
        actions,
    });

    if (current.sub === "albums") {
        const albums = await invokeJSON("netease_artist_albums", {
            id: String(current.id),
            limit: 50,
            offset: 0,
        });
        const grid = cardGridHtml(albums, (a) => `
          <button class="ne-card" data-act="album" data-id="${a.id || 0}">
            <img class="ne-card-pic" src="${esc(a.pic)}" alt="" loading="lazy" />
            <div class="ne-card-name">${esc(a.name)}</div>
            <div class="ne-card-sub">${esc(fmtDate(a.publishTime))} · ${a.size || 0} 首</div>
          </button>`);
        return hero + sectionHtml("全部专辑", grid);
    }
    if (current.sub === "desc") {
        const desc = await invokeJSON("netease_artist_desc", { id: String(current.id) });
        const intro = (desc?.introduction || [])
            .map((seg) => `<p class="ne-desc-sub">${esc(seg.text)}</p>`)
            .join("");
        return hero + sectionHtml("歌手简介", `<p class="ne-desc">${esc(desc?.briefDesc || "")}</p>${intro}`);
    }
    if (current.sub === "similar") {
        const list = await invokeJSON("netease_similar_artists", { id: String(current.id) });
        const grid = cardGridHtml(list, (a) => `
          <button class="ne-card" data-act="artist" data-id="${a.id || 0}">
            <img class="ne-card-pic is-round" src="${esc(a.pic)}" alt="" loading="lazy" />
            <div class="ne-card-name">${esc(a.name)}</div>
            <div class="ne-card-sub">${esc((a.alias || []).join(" / "))}</div>
          </button>`);
        return hero + sectionHtml("相似歌手", grid);
    }
    return hero + sectionHtml("热门作品", songRowsHtml(songs || detail.hotSongs || []));
}

async function playlistBody(current) {
    const cookie = ctx.getCookie();
    const detail = await invokeJSON("netease_playlist_detail", {
        id: String(current.id),
        cookie: cookie || null,
    });
    if (!detail) return emptyBody("歌单不存在");
    const me = await getMe();
    const isOwner = me && Number(me.userId) === Number(detail.creator?.id);
    const actions = `
      <button class="ghost-btn" data-act="sub-playlist" data-id="${detail.id}" data-t="${detail.subscribed ? "0" : "1"}">
        ${detail.subscribed ? "取消收藏" : "收藏歌单"}
      </button>
      ${isOwner ? `<button class="ghost-btn" data-act="edit-playlist" data-id="${detail.id}">编辑信息</button>` : ""}
      ${isOwner ? `<button class="ghost-btn" data-act="add-current" data-id="${detail.id}">加入当前歌曲</button>` : ""}
      ${isOwner ? `<button class="ghost-btn is-danger" data-act="del-playlist" data-id="${detail.id}">删除歌单</button>` : ""}`;
    const hero = heroHtml({
        cover: detail.pic,
        title: detail.name,
        tags: detail.tags || [],
        sub: `创建者 ${detail.creator?.name || "未知"} · ${detail.trackCount || 0} 首 · 播放 ${fmtCount(
            detail.playCount,
        )}`,
        actions,
    });
    const desc = detail.description
        ? sectionHtml("歌单简介", `<p class="ne-desc">${esc(detail.description)}</p>`)
        : "";

    if (current.sub === "comments") {
        const thread = threadIdFor("playlist", detail.id);
        const data = await invokeJSON("netease_comments", {
            id: String(detail.id),
            limit: 30,
            offset: 0,
            threadId: thread,
        });
        return hero + desc + commentsBlockHtml(data, thread);
    }
    if (current.sub === "fans") {
        const users = await invokeJSON("netease_playlist_subscribers", {
            id: String(detail.id),
            limit: 60,
            offset: 0,
        });
        const grid = cardGridHtml(users, (u) => `
          <button class="ne-card" data-act="user" data-id="${u.id || 0}">
            <img class="ne-card-pic is-round" src="${esc(u.pic)}" alt="" loading="lazy" />
            <div class="ne-card-name">${esc(u.name)}</div>
            <div class="ne-card-sub">${esc(u.signature || "TA 收藏了这个歌单")}</div>
          </button>`);
        return hero + sectionHtml("收藏者", grid);
    }
    const meta = `
      <div class="ne-meta-grid">
        <div class="ne-meta-item"><span>播放次数</span><b>${fmtCount(detail.playCount)}</b></div>
        <div class="ne-meta-item"><span>收藏</span><b>${fmtCount(detail.subscribedCount)}</b></div>
        <div class="ne-meta-item"><span>分享</span><b>${fmtCount(detail.shareCount)}</b></div>
        <div class="ne-meta-item"><span>评论</span><b>${fmtCount(detail.commentCount)}</b></div>
        <div class="ne-meta-item"><span>更新</span><b>${esc(fmtDate(detail.updateTime || detail.createTime))}</b></div>
        <div class="ne-meta-item"><span>曲目</span><b>${detail.trackCount || 0} 首</b></div>
      </div>`;
    return hero + desc + meta;
}

async function userBody(current) {
    const cookie = ctx.getCookie();
    const info = await invokeJSON("netease_user_info", { uid: String(current.id), cookie: cookie || null });
    if (!info) return emptyBody("用户不存在");
    const me = await getMe();
    const isSelf = me && Number(me.userId) === Number(info.id);
    const actions = isSelf
        ? `<button class="ghost-btn" data-act="create-playlist">新建歌单</button>`
        : cookie
          ? `<button class="ghost-btn" data-act="follow-user" data-id="${info.id}" data-t="1">关注 TA</button>`
          : "";
    const hero = heroHtml({
        cover: info.pic,
        title: info.name,
        tags: [info.vipType ? "VIP" : "", isSelf ? "我" : ""].filter(Boolean),
        sub: `关注 ${fmtCount(info.follows)} · 粉丝 ${fmtCount(info.followeds)} · 歌单 ${
            info.playlistCount || 0
        }`,
        actions,
    });

    if (current.sub === "cloud") {
        if (!cookie) return hero + emptyBody("登录后才能查看音乐云盘");
        const songs = await invokeJSON("netease_cloud_songs", { limit: 100, offset: 0, cookie });
        return hero + sectionHtml("音乐云盘", songRowsHtml(songs));
    }
    if (current.sub === "follows") {
        const users = await invokeJSON("netease_user_follows", {
            uid: String(info.id),
            limit: 100,
            offset: 0,
        });
        return hero + sectionHtml("关注", userGrid(users, "关注"));
    }
    if (current.sub === "followeds") {
        if (!cookie) return hero + emptyBody("登录后才能查看粉丝列表");
        const users = await invokeJSON("netease_user_followeds", {
            uid: String(info.id),
            limit: 100,
            offset: 0,
            cookie,
        });
        return hero + sectionHtml("粉丝", userGrid(users, "粉丝"));
    }
    if (current.sub === "playlists") {
        const playlists = await invokeJSON("netease_user_playlists_of", {
            uid: String(info.id),
            limit: 100,
            offset: 0,
        });
        return hero + sectionHtml("TA 的歌单", playlistCardGrid(playlists, { collect: true }));
    }
    if (!cookie) return hero + emptyBody("登录后才能查看听歌排行");
    const kind = Number(current.recordKind) === 0 ? 0 : 1;
    const songs = await invokeJSON("netease_play_record", {
        uid: String(info.id),
        kind,
        cookie,
    });
    const seg = `<div class="ne-seg">
        <button class="ne-seg-btn${kind === 1 ? " is-on" : ""}" data-act="record-kind" data-kind="1">最近一周</button>
        <button class="ne-seg-btn${kind === 0 ? " is-on" : ""}" data-act="record-kind" data-kind="0">所有时间</button>
      </div>`;
    return hero + seg + sectionHtml("听歌排行", songRowsHtml(songs, { numbered: true }));
}

function userGrid(users, fallbackSub) {
    return cardGridHtml(users, (u) => `
      <button class="ne-card" data-act="user" data-id="${u.id || 0}">
        <img class="ne-card-pic is-round" src="${esc(u.pic)}" alt="" loading="lazy" />
        <div class="ne-card-name">${esc(u.name || "用户")}</div>
        <div class="ne-card-sub">${esc(u.signature || fallbackSub)}</div>
      </button>`);
}

async function songBody(current) {
    if (current.sub === "comments") {
        const thread = threadIdFor("song", current.id);
        const data = await invokeJSON("netease_comments", {
            id: String(current.id),
            limit: 30,
            offset: 0,
            threadId: thread,
        });
        return commentsBlockHtml(data, thread);
    }
    const songs = await invokeJSON("netease_similar_songs", { id: String(current.id) });
    return sectionHtml("相似歌曲", songRowsHtml(songs));
}

async function commentsBody(current) {
    const thread = String(current.id);
    const data = await invokeJSON("netease_comments", {
        id: "",
        limit: 30,
        offset: 0,
        threadId: thread,
    });
    return commentsBlockHtml(data, thread);
}

// ================= 渲染与导航 =================

function navHtml() {
    const items = NAVS[view.kind] || [];
    if (items.length <= 1) return `<div class="settings-nav-title">网易云</div>`;
    return `<div class="settings-nav-title">${esc(PAGE_TITLES[view.kind] || "网易云")}</div>${items
        .map(
            ([key, label]) =>
                `<button class="settings-nav-item${view.sub === key ? " active" : ""}" data-nav="${key}">${esc(
                    label,
                )}</button>`,
        )
        .join("")}`;
}

function pageTitle() {
    const top = stack[stack.length - 1] || {};
    const base = top.label || PAGE_TITLES[view.kind] || "网易云";
    const items = NAVS[view.kind] || [];
    const sub = items.find(([key]) => key === view.sub);
    if (items.length > 1 && sub) return `${base} · ${sub[1]}`;
    return base;
}

async function renderView() {
    if (!els) return;
    const seq = ++token;
    listStore.clear();
    els.nav.innerHTML = navHtml();
    els.title.textContent = pageTitle();
    els.back.hidden = stack.length <= 1;
    els.body.innerHTML = loadingHtml();
    els.body.scrollTop = 0;
    let html;
    try {
        html = await bodyHtmlFor(view);
    } catch (err) {
        html = errorHtml(String(err || "加载失败"));
    }
    if (seq !== token) return;
    els.body.innerHTML = html;
}

function show() {
    els.overlay.classList.add("open");
}

function close() {
    els?.overlay.classList.remove("open");
    token += 1;
}

function ensureDom() {
    if (els) return els;
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    overlay.id = "modal-ne-extra";
    overlay.innerHTML = `
      <div class="modal settings-modal ne-extra-modal">
        <div class="settings-nav" id="ne-extra-nav"></div>
        <div class="settings-main">
          <div class="settings-main-head">
            <div class="ne-head-left">
              <button class="ne-back" id="ne-extra-back" title="返回" hidden>&larr;</button>
              <h3 id="ne-extra-title">网易云</h3>
            </div>
            <button class="modal-close" id="ne-extra-close" title="关闭">
              <svg class="icon"><use href="#ico-xmark" /></svg>
            </button>
          </div>
          <div class="settings-body ne-extra-body" id="ne-extra-body"></div>
        </div>
      </div>`;
    document.body.appendChild(overlay);

    els = {
        overlay,
        nav: overlay.querySelector("#ne-extra-nav"),
        title: overlay.querySelector("#ne-extra-title"),
        body: overlay.querySelector("#ne-extra-body"),
        back: overlay.querySelector("#ne-extra-back"),
    };

    overlay.addEventListener("click", (e) => {
        if (e.target === overlay) close();
    });
    overlay.querySelector("#ne-extra-close").addEventListener("click", close);
    els.back.addEventListener("click", () => {
        if (stack.length > 1) {
            stack.pop();
            const top = stack[stack.length - 1];
            view = { ...view, ...top, sub: top.sub || (NAVS[top.kind] || [[null]])[0][0] };
            renderView();
        }
    });
    els.nav.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-nav]");
        if (!btn) return;
        view = { ...view, sub: btn.dataset.nav, recordKind: 1 };
        renderView();
    });
    els.body.addEventListener("click", onBodyClick);
    return els;
}

function pushPage(kind, id, label, sub) {
    // 记录离开前的子页，返回时能回到原标签
    if (stack.length) stack[stack.length - 1].sub = view.sub;
    const first = (NAVS[kind] || [["", ""]])[0][0];
    stack.push({ kind, id, label, sub: sub || first });
    view = { kind, id, label, sub: sub || first, recordKind: 1, cat: "" };
    show();
    renderView();
}

// 从外部入口打开时重置堆栈
function resetTo(kind, id, label, sub) {
    stack = [];
    pushPage(kind, id, label, sub);
}

export function openAlbumDetail(id) {
    if (!id) return;
    resetTo("album", String(id), "专辑");
}

export function openArtistDetail(id) {
    if (!id) return;
    resetTo("artist", String(id), "歌手");
}

export function openPlaylistDetail(id) {
    if (!id) return;
    resetTo("playlist", String(id), "歌单");
}

export function openUserDetail(id) {
    if (!id) return;
    resetTo("user", String(id), "用户");
}

export async function openUserCenter() {
    const cookie = ctx.getCookie();
    if (!cookie) {
        ctx.tip("请先登录网易云账号", "err");
        return;
    }
    const me = await getMe();
    if (!me?.userId) {
        ctx.tip("读取账号信息失败，请重新登录", "err");
        return;
    }
    resetTo("user", String(me.userId), me.nickname || "我的音乐");
}

export function openSongExtras(id) {
    if (!id) return;
    resetTo("song", String(id), "歌曲");
}

export function openCommentsPanel(threadId, title = "评论") {
    if (!threadId) return;
    stack = [{ kind: "comments", id: threadId, label: title, sub: "comments" }];
    view = { kind: "comments", id: threadId, label: title, sub: "comments", recordKind: 1, cat: "" };
    show();
    renderView();
}

export function openDiscover(tab = "new") {
    stack = [{ kind: "discover", id: "", label: "发现音乐", sub: tab }];
    view = { kind: "discover", id: "", label: "发现音乐", sub: tab, recordKind: 1, cat: "" };
    show();
    renderView();
}

export function openHotSearch() {
    openDiscover("hot");
}

// ================= 交互 =================

async function onBodyClick(e) {
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const act = btn.dataset.act;
    const cookie = ctx.getCookie();
    try {
        switch (act) {
            case "play": {
                const songs = listStore.get(btn.dataset.list);
                if (songs?.length) ctx.playSongFromList(songs, Number(btn.dataset.index) || 0);
                return;
            }
            case "play-all": {
                const songs = listStore.get(btn.dataset.list);
                if (songs?.length) ctx.playSongFromList(songs, 0);
                return;
            }
            case "album":
                openAlbumDetail(btn.dataset.id);
                return;
            case "artist":
                openArtistDetail(btn.dataset.id);
                return;
            case "playlist":
                openPlaylistDetail(btn.dataset.id);
                return;
            case "user":
                openUserDetail(btn.dataset.id);
                return;
            case "mv":
                if (typeof ctx.openMv === "function") {
                    ctx.openMv({
                        id: Number(btn.dataset.id) || 0,
                        name: btn.dataset.name || "",
                        artist: btn.dataset.artist || "",
                        cover: btn.dataset.pic || "",
                    });
                }
                return;
            case "comments":
                openCommentsPanel(btn.dataset.thread, "评论");
                return;
            case "search-word": {
                const word = btn.dataset.word || "";
                if (!word) return;
                close();
                ctx.doSearch(word);
                return;
            }
            case "cate":
                view = { ...view, sub: "high", cat: btn.dataset.name || "" };
                renderView();
                return;
            case "clear-cat":
                view = { ...view, sub: "high", cat: "" };
                renderView();
                return;
            case "record-kind":
                view = { ...view, recordKind: Number(btn.dataset.kind) || 1 };
                renderView();
                return;
            case "like-comment": {
                if (!cookie) {
                    ctx.tip("登录后才能点赞评论", "err");
                    return;
                }
                const liked = btn.dataset.liked === "1";
                await ctx.invoke("netease_comment_like", {
                    threadId: btn.dataset.thread,
                    commentId: String(btn.dataset.cid || ""),
                    like: !liked,
                    cookie,
                });
                btn.dataset.liked = liked ? "0" : "1";
                const count = Number((btn.textContent.match(/\d+/) || [0])[0]) || 0;
                btn.textContent = `赞 ${likeDelta(count, liked)}`;
                return;
            }
            case "post-comment": {
                if (!cookie) {
                    ctx.tip("登录后才能评论", "err");
                    return;
                }
                const input = els.body.querySelector("#ne-comment-input");
                const content = (input?.value || "").trim();
                if (!content) {
                    ctx.tip("评论内容不能为空", "err");
                    return;
                }
                await ctx.invoke("netease_comment_post", {
                    threadId: btn.dataset.thread,
                    content,
                    cookie,
                });
                ctx.tip("评论已发布", "ok");
                renderView();
                return;
            }
            case "more-comments": {
                const thread = btn.dataset.thread;
                const offset = Number(btn.dataset.offset) || 0;
                btn.disabled = true;
                btn.textContent = "加载中…";
                const data = await invokeJSON("netease_comments", {
                    id: "",
                    limit: 30,
                    offset,
                    threadId: thread,
                });
                const wrap = btn.closest(".ne-more");
                const holder = document.createElement("div");
                holder.innerHTML = commentsBlockHtml(data, thread, { showForm: false });
                const newList = holder.querySelector(".ne-comments");
                const oldList = els.body.querySelector(".ne-comments");
                if (oldList && newList) {
                    while (newList.firstChild) oldList.appendChild(newList.firstChild);
                }
                if (data?.more) {
                    btn.dataset.offset = String(offset + (data.comments?.length || 0));
                    btn.disabled = false;
                    btn.textContent = "加载更多";
                } else {
                    wrap?.remove();
                }
                return;
            }
            case "sub-album":
            case "sub-artist":
            case "sub-playlist": {
                if (!cookie) {
                    ctx.tip("登录后才能收藏", "err");
                    return;
                }
                const cmd = {
                    "sub-album": "netease_album_subscribe",
                    "sub-artist": "netease_artist_subscribe",
                    "sub-playlist": "netease_playlist_subscribe",
                }[act];
                const subscribing = btn.dataset.t === "1";
                await ctx.invoke(cmd, {
                    id: String(btn.dataset.id),
                    t: subscribing,
                    cookie,
                });
                // 就地更新状态，避免整页重渲染时订阅态尚未刷新导致按钮回跳
                const compact = btn.dataset.compact === "1";
                if (act === "sub-playlist") {
                    btn.dataset.t = subscribing ? "0" : "1";
                    btn.textContent = compact
                        ? subscribing
                            ? "已收藏"
                            : "收藏"
                        : subscribing
                          ? "取消收藏"
                          : "收藏歌单";
                } else if (act === "sub-album") {
                    btn.dataset.t = subscribing ? "0" : "1";
                    btn.textContent = subscribing ? "取消收藏" : "收藏专辑";
                }
                ctx.tip(subscribing ? "已收藏" : "已取消收藏", "ok");
                // 通知侧栏刷新「网易云歌单」列表，收藏后能立刻看到
                if (act === "sub-playlist") ctx.onPlaylistChanged?.();
                return;
            }
            case "follow-user": {
                if (!cookie) {
                    ctx.tip("登录后才能关注", "err");
                    return;
                }
                await ctx.invoke("netease_user_follow", {
                    uid: String(btn.dataset.id),
                    t: btn.dataset.t === "1",
                    cookie,
                });
                ctx.tip(btn.dataset.t === "1" ? "已关注" : "已取消关注", "ok");
                renderView();
                return;
            }
            case "create-playlist": {
                if (!cookie) {
                    ctx.tip("登录后才能创建歌单", "err");
                    return;
                }
                const name = window.prompt("新歌单名称");
                if (!name || !name.trim()) return;
                const res = await invokeJSON("netease_playlist_create", {
                    name: name.trim(),
                    privacy: false,
                    cookie,
                });
                ctx.tip("歌单已创建", "ok");
                ctx.onPlaylistChanged?.();
                if (res?.id) openPlaylistDetail(res.id);
                else renderView();
                return;
            }
            case "edit-playlist": {
                if (!cookie) {
                    ctx.tip("登录后才能编辑歌单", "err");
                    return;
                }
                await showPlaylistEditor(btn.dataset.id);
                return;
            }
            case "add-current": {
                if (!cookie) {
                    ctx.tip("登录后才能操作歌单", "err");
                    return;
                }
                const song = ctx.getCurrentSong?.();
                const id = song?.url?.startsWith("netease-url:")
                    ? Number(song.url.slice("netease-url:".length))
                    : 0;
                if (!id) {
                    ctx.tip("当前播放的不是网易云歌曲", "err");
                    return;
                }
                await ctx.invoke("netease_playlist_tracks", {
                    id: String(btn.dataset.id),
                    op: "add",
                    trackIds: [id],
                    cookie,
                });
                ctx.tip("已加入歌单", "ok");
                return;
            }
            case "del-playlist": {
                if (!cookie) {
                    ctx.tip("登录后才能删除歌单", "err");
                    return;
                }
                const ask =
                    typeof ctx.confirm === "function"
                        ? await ctx.confirm("确定删除这个歌单吗？该操作不可恢复。")
                        : window.confirm("确定删除这个歌单吗？该操作不可恢复。");
                if (!ask) return;
                await ctx.invoke("netease_playlist_delete", {
                    id: String(btn.dataset.id),
                    cookie,
                });
                ctx.tip("歌单已删除", "ok");
                ctx.onPlaylistChanged?.();
                close();
                return;
            }
            default:
                return;
        }
    } catch (err) {
        ctx.tip(String(err || "操作失败"), "err");
    }
}

function likeDelta(count, wasLiked) {
    if (wasLiked) return Math.max(0, count - 1);
    return count + 1;
}

async function showPlaylistEditor(id) {
    const cookie = ctx.getCookie();
    const detail = await invokeJSON("netease_playlist_detail", {
        id: String(id),
        cookie: cookie || null,
    });
    if (!detail) return;
    els.title.textContent = "编辑歌单";
    els.body.innerHTML = `
      <div class="ne-form">
        <label class="ne-field"><span>歌单名称</span>
          <input class="ne-input" id="ne-pl-name" value="${esc(detail.name)}" maxlength="40" />
        </label>
        <label class="ne-field"><span>标签（用逗号分隔）</span>
          <input class="ne-input" id="ne-pl-tags" value="${esc((detail.tags || []).join(","))}" />
        </label>
        <label class="ne-field"><span>简介</span>
          <textarea class="ne-textarea" id="ne-pl-desc" maxlength="1000">${esc(detail.description || "")}</textarea>
        </label>
        <div class="ne-actions">
          <button class="primary-btn" id="ne-pl-save">保存</button>
          <button class="ghost-btn" id="ne-pl-cancel">取消</button>
        </div>
      </div>`;
    els.body.querySelector("#ne-pl-cancel").addEventListener("click", renderView);
    els.body.querySelector("#ne-pl-save").addEventListener("click", async () => {
        try {
            await ctx.invoke("netease_playlist_update", {
                id: String(id),
                name: els.body.querySelector("#ne-pl-name").value,
                desc: els.body.querySelector("#ne-pl-desc").value,
                tags: els.body.querySelector("#ne-pl-tags").value,
                cookie,
            });
            ctx.tip("歌单信息已更新", "ok");
            renderView();
        } catch (err) {
            ctx.tip(String(err || "保存失败"), "err");
        }
    });
}

// ================= 搜索联想 =================

export function attachSearchSuggest(inputEl) {
    if (!inputEl || inputEl.dataset.neSuggestBound) return;
    inputEl.dataset.neSuggestBound = "1";
    const host = inputEl.closest(".search-page-bar") || inputEl.parentElement;
    if (!host) return;
    host.classList.add("ne-suggest-host");
    const panel = document.createElement("div");
    panel.className = "ne-suggest";
    panel.hidden = true;
    host.appendChild(panel);

    let timer = 0;
    let seq = 0;

    const hide = () => {
        panel.hidden = true;
        panel.innerHTML = "";
    };

    const render = (data) => {
        const groups = [];
        if (data?.songs?.length) {
            groups.push(
                `<div class="ne-suggest-group"><span>单曲</span>${data.songs
                    .slice(0, 5)
                    .map(
                        (s) =>
                            `<button class="ne-suggest-item" data-suggest="song" data-name="${esc(
                                s.name,
                            )}">${esc(s.name)}<small>${esc(s.artist || "")}</small></button>`,
                    )
                    .join("")}</div>`,
            );
        }
        if (data?.artists?.length) {
            groups.push(
                `<div class="ne-suggest-group"><span>歌手</span>${data.artists
                    .slice(0, 3)
                    .map(
                        (a) =>
                            `<button class="ne-suggest-item" data-suggest="artist" data-id="${a.id}">${esc(
                                a.name,
                            )}</button>`,
                    )
                    .join("")}</div>`,
            );
        }
        if (data?.albums?.length) {
            groups.push(
                `<div class="ne-suggest-group"><span>专辑</span>${data.albums
                    .slice(0, 3)
                    .map(
                        (a) =>
                            `<button class="ne-suggest-item" data-suggest="album" data-id="${a.id}">${esc(
                                a.name,
                            )}</button>`,
                    )
                    .join("")}</div>`,
            );
        }
        if (data?.playlists?.length) {
            groups.push(
                `<div class="ne-suggest-group"><span>歌单</span>${data.playlists
                    .slice(0, 3)
                    .map(
                        (p) =>
                            `<button class="ne-suggest-item" data-suggest="playlist" data-id="${p.id}">${esc(
                                p.name,
                            )}</button>`,
                    )
                    .join("")}</div>`,
            );
        }
        if (!groups.length) {
            hide();
            return;
        }
        panel.innerHTML = groups.join("");
        panel.hidden = false;
    };

    inputEl.addEventListener("input", () => {
        const keyword = inputEl.value.trim();
        clearTimeout(timer);
        if (!keyword) {
            hide();
            return;
        }
        timer = setTimeout(async () => {
            const my = ++seq;
            try {
                const data = await invokeJSON("netease_search_suggest", { keyword });
                if (my !== seq) return;
                render(data);
            } catch (_) {
                hide();
            }
        }, 220);
    });
    inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Escape") hide();
    });
    inputEl.addEventListener("blur", () => {
        setTimeout(hide, 160);
    });
    panel.addEventListener("mousedown", (e) => e.preventDefault());
    panel.addEventListener("click", (e) => {
        const btn = e.target.closest("[data-suggest]");
        if (!btn) return;
        hide();
        if (btn.dataset.suggest === "song") {
            ctx.doSearch(btn.dataset.name || "");
        } else if (btn.dataset.suggest === "artist") {
            openArtistDetail(btn.dataset.id);
        } else if (btn.dataset.suggest === "album") {
            openAlbumDetail(btn.dataset.id);
        } else if (btn.dataset.suggest === "playlist") {
            openPlaylistDetail(btn.dataset.id);
        }
    });
}

// ================= 初始化 =================

export function initNeteaseExtra(options = {}) {
    Object.assign(ctx, options);
    ensureDom();
    return {
        openAlbumDetail,
        openArtistDetail,
        openPlaylistDetail,
        openUserDetail,
        openUserCenter,
        openSongExtras,
        openCommentsPanel,
        openDiscover,
        openHotSearch,
        attachSearchSuggest,
    };
}
