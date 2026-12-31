const fs = require("fs");
const path = require("path");

// 扫描 output/sites/<slug>/site.json，生成 output/index.html 门户
const outputDir = path.resolve(process.env.SITEONE_OUTPUT || path.join(__dirname, "..", "output"));
const sitesDir = path.join(outputDir, "sites");

function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function dirSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += dirSize(full);
    else total += fs.statSync(full).size;
  }
  return total;
}

fs.mkdirSync(sitesDir, {recursive:true});
const sites = [];

// 整站：output/sites/<slug>/site.json
for (const entry of fs.readdirSync(sitesDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  if (entry.name === "yard") continue;
  const dir = path.join(sitesDir, entry.name);
  const metaFile = path.join(dir, "site.json");
  if (!fs.existsSync(metaFile)) {
    console.warn("跳过缺少 site.json 的目录:", entry.name);
    continue;
  }
  const meta = JSON.parse(fs.readFileSync(metaFile, "utf8"));
  const entryFile = path.join(dir, meta.entry || "index.html");
  if (!fs.existsSync(entryFile)) {
    console.warn("入口不存在，跳过:", entry.name, meta.entry);
    continue;
  }
  const previewFile = ["preview.png", "preview.jpg", "preview.webp"].find((name) => fs.existsSync(path.join(dir, name)));
  sites.push({
    ...meta,
    slug: meta.slug || entry.name,
    type: "site",
    requiresServer: true,
    href: `sites/${entry.name}/${meta.entry || "index.html"}`,
    preview: previewFile ? `sites/${entry.name}/${previewFile}` : null,
    sizeMB: Number((dirSize(dir) / 1048576).toFixed(1)),
  });
}

// 单文件：output/single/<slug>.html + <slug>.json
const singleDir = path.join(outputDir, "single");
if (fs.existsSync(singleDir)) {
  for (const entry of fs.readdirSync(singleDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const slug = entry.name.replace(/\.json$/, "");
    const htmlFile = path.join(singleDir, slug + ".html");
    if (!fs.existsSync(htmlFile)) {
      console.warn("缺少单文件 HTML，跳过:", slug);
      continue;
    }
    const meta = JSON.parse(fs.readFileSync(path.join(singleDir, entry.name), "utf8"));
    const previewFile = ["png", "jpg", "webp"].find((ext) => fs.existsSync(path.join(singleDir, `${slug}.${ext}`)));
    sites.push({
      ...meta,
      slug,
      type: "single",
      requiresServer: false,
      href: `single/${slug}.html`,
      preview: previewFile ? `single/${slug}.${previewFile}` : null,
      sizeMB: Number((fs.statSync(htmlFile).size / 1048576).toFixed(1)),
    });
  }
}

sites.sort((a, b) => String(b.capturedAt).localeCompare(String(a.capturedAt)));

const categories = [...new Set(sites.map((item) => item.category).filter(Boolean))];
const totalMB = Number(sites.reduce((sum, item) => sum + item.sizeMB, 0).toFixed(0));

const registered = new Map();
const registry = path.join(__dirname, "../yard");
if (fs.existsSync(registry)) for (const file of fs.readdirSync(registry)) {
  if (!/^[a-z0-9-]+[.]json$/.test(file)) continue;
  const item = JSON.parse(fs.readFileSync(path.join(registry,file),"utf8"));
  if (file !== item.id+".json") throw Error("作品 ID 与文件名不一致 "+file);
  const output = path.resolve(registry,item.output);
  registered.set(item.type==="single"?output:path.join(output,item.entry),item.id);
}
const cards = sites.map((site) => {
  let id = registered.get(path.resolve(outputDir,site.href));
  // Only derive paths from actual filenames, never from metadata output/cover fields.
  if (!id && outputDir===path.resolve(__dirname,'../output')) {
    const [kind,filename,...rest]=site.href.split('/');
    const slug=kind==='single'?filename.slice(0,-5):filename;
    const key=kind+'-'+slug;
    const entry=kind==='single'?'index.html':rest.join('/');
    const cover=site.preview?path.join(outputDir,site.preview):path.resolve(__dirname,'../../zsq-memory-3d/creative/covers',key+'.jpg');
    if (fs.existsSync(cover) && entry.endsWith('.html') && !entry.split('/').some(part=>!part || part.startsWith('.'))) {
      id=/^[a-z0-9-]{1,63}$/.test(key)?key:'auto-'+require('node:crypto').createHash('sha256').update(key).digest('hex').slice(0,20);
      const dir=path.resolve(__dirname,'../tmp/yard');
      fs.mkdirSync(dir,{recursive:true});
      if (fs.existsSync(path.join(registry,id+'.json'))) throw Error('作品 ID 冲突 '+id);
      const manifest={schema:1,id,title:site.title||slug,summary:site.summary||site.title||slug,
        category:site.category||'其他',space:'creative',visibility:'private',type:site.type,
        output:path.relative(dir,path.join(outputDir,kind,filename)),entry,
        cover:path.relative(dir,cover)};
      fs.writeFileSync(path.join(dir,id+'.json'),JSON.stringify(manifest,null,2));
    }
  }
  const tags = [
    `<span class="tag">${escapeHtml(site.type === "site" ? "整站" : "单文件")}</span>`,
    site.category ? `<span class="tag cat">${escapeHtml(site.category)}</span>` : "",
    site.requiresServer ? `<span class="tag warn">需本地服务</span>` : "",
  ].join("");
  const stack = (site.stack || []).join(" · ");
  const source = /^https?:[/][/]/i.test(site.sourceUrl || "")
    ? `<a class="ghost" href="${escapeHtml(site.sourceUrl)}" target="_blank" rel="noreferrer">原始站点</a>`
    : "";
  const shot = site.preview
    ? `<img src="${escapeHtml(encodeURI(site.preview))}" alt="${escapeHtml(site.title)} 预览" loading="lazy">`
    : `<div class="ph"><span>${escapeHtml((site.title || "?").slice(0, 1))}</span></div>`;
  return `    <article class="card" data-cat="${escapeHtml(site.category || "")}" data-key="${escapeHtml([site.title, site.category, stack, site.summary].join(" ").toLowerCase())}">
      <a class="shot" href="${escapeHtml(encodeURI(site.href))}">${shot}</a>
      <div class="body">
        <div class="head">
          <h2>${escapeHtml(site.title)}</h2>
          <div class="tags">${tags}</div>
        </div>
        <p class="sum">${escapeHtml(site.summary || "")}</p>
        <p class="meta">${escapeHtml(site.capturedAt || "")} · ${site.sizeMB} MB${stack ? " · " + escapeHtml(stack) : ""}</p>
        ${site.notes ? `<p class="note">${escapeHtml(site.notes)}</p>` : ""}
        <div class="acts">
          <a class="open" href="${escapeHtml(encodeURI(site.href))}">打开预览</a>
          ${id ? `<button hidden class="open publish" data-id="${id}">发布到小院 · 私密</button>` : ""}
          ${source}
        </div>
      </div>
    </article>`;
}).join("\n");

const filters = ["全部", ...categories].map((name, index) =>
  `<button class="chip${index === 0 ? " on" : ""}" data-cat="${index === 0 ? "all" : escapeHtml(name)}">${escapeHtml(name)}</button>`,
).join("");

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="icon" href="./zhi-mark.png">
<title>还原站点库 · 本地预览</title>
<style>
  :root{
    --bg:#0d1214;--panel:#151d21;--line:#243136;--text:#e8efef;--muted:#8fa3a8;
    --mint:#5fd8c4;--warn:#e9b168;
    font-family:'Segoe UI','Microsoft YaHei UI','Microsoft YaHei','PingFang SC','Noto Sans SC',sans-serif;
  }
  *{box-sizing:border-box}
  body{margin:0;background:radial-gradient(1200px 600px at 20% -10%,#173036 0%,#0d1214 55%) no-repeat,#0d1214;color:var(--text);min-height:100vh}
  .wrap{width:min(1280px,92vw);margin:0 auto}
  header{padding:64px 0 28px;border-bottom:1px solid var(--line)}
  h1{margin:0;font-size:clamp(28px,4vw,44px);letter-spacing:.02em}
  .lede{margin:14px 0 0;color:var(--muted);font-size:15px}
  .lede b{color:var(--mint)}
  .bar{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:26px}
  #q{flex:1 1 260px;min-width:220px;padding:11px 14px;border-radius:10px;border:1px solid var(--line);background:#0f171a;color:var(--text);font-size:14px;outline:none}
  #q:focus{border-color:#3c5c63}
  .chip{padding:8px 14px;border-radius:999px;border:1px solid var(--line);background:transparent;color:var(--muted);font-size:13px;cursor:pointer;transition:.15s}
  .chip:hover{color:var(--text);border-color:#3c5c63}
  .chip.on{background:#1c3a3c;border-color:#2f6b66;color:var(--mint)}
  main{padding:34px 0 60px;display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:20px}
  .card{background:var(--panel);border:1px solid var(--line);border-radius:16px;overflow:hidden;display:flex;flex-direction:column;transition:.18s}
  .card:hover{transform:translateY(-3px);border-color:#33575c}
  .shot{display:block;aspect-ratio:16/9;background:#0a1113;overflow:hidden;text-decoration:none}
  .shot img{width:100%;height:100%;object-fit:cover;display:block}
  .ph{width:100%;height:100%;display:grid;place-items:center;background:linear-gradient(135deg,#16333a,#0b1518 70%)}
  .ph span{font-size:44px;font-weight:700;color:#2c5a5f}
  .body{padding:16px 18px 18px;display:flex;flex-direction:column;gap:9px;flex:1}
  .head{display:flex;gap:10px;align-items:flex-start;justify-content:space-between}
  h2{margin:0;font-size:17px;line-height:1.35;letter-spacing:.01em}
  .tags{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}
  .tag{font-size:11px;padding:3px 7px;border-radius:6px;background:#1e2a2e;color:var(--muted);white-space:nowrap}
  .tag.cat{background:#17333a;color:#9fd8cf}
  .tag.warn{background:#3a2f1c;color:var(--warn)}
  .sum{margin:0;color:#c3d2d4;font-size:13.5px;line-height:1.6}
  .meta{margin:0;color:#6f858a;font-size:12px}
  .note{margin:0;color:#7e9296;font-size:12px;line-height:1.55;border-left:2px solid #26383c;padding-left:8px}
  .publish{cursor:pointer;border:0;background:#eac285;color:#192526}.publish:hover{background:#ffda9f}.acts{flex-wrap:wrap;margin-top:auto;display:flex;gap:10px;padding-top:6px}
  .open{padding:8px 14px;border-radius:9px;background:#1d4a46;color:#b8f2e6;text-decoration:none;font-size:13px;font-weight:600}
  .open:hover{background:#256058}
  .ghost{padding:8px 12px;border-radius:9px;border:1px solid var(--line);color:var(--muted);text-decoration:none;font-size:13px}
  .ghost:hover{color:var(--text);border-color:#3c5c63}
  .empty{grid-column:1/-1;color:var(--muted);text-align:center;padding:40px 0}
  footer{border-top:1px solid var(--line);padding:24px 0 40px;color:#61757a;font-size:12.5px;line-height:1.8}
  footer code{background:#131f22;padding:2px 6px;border-radius:5px;color:#9fd8cf}
  @media(max-width:560px){header{padding-top:40px}.head{flex-direction:column}.tags{justify-content:flex-start}}
</style>
</head>
<body>
<header>
  <div class="wrap">
    <h1 style="display:flex;align-items:center;gap:16px;flex-wrap:wrap"><img src="./zhi-signature.png" width="144" height="81" style="filter:brightness(1.3) drop-shadow(0 0 1px #fffb)" alt="致逝去">还原站点库</h1>
    <p class="lede">本地抓取并还原的站点合集，共 <b>${sites.length}</b> 个，约 <b>${totalMB} MB</b>。点击卡片即可预览。</p>
    <div class="bar">
      <input id="q" type="search" placeholder="搜索名称、分类或技术栈…" aria-label="搜索站点">
      ${filters}
    </div>
  </div>
</header>
<main class="wrap" id="grid">
${cards}
  <p class="empty" id="empty" hidden>没有匹配的站点</p>
</main>
<footer>
  <div class="wrap">
    由 <code>scripts/build-portal.js</code> 自动生成，新增站点请遵循 <code>CLONE-RULES.md</code> 的目录规范。<br>
    本地启动：<code>node scripts/serve-local.js output 8000</code>，然后访问 <code>http://127.0.0.1:8000/</code>。
  </div>
</footer>
<script>
  if(location.origin==='http://127.0.0.1:8124') for(const button of document.querySelectorAll('.publish')){
    button.hidden=false
    button.onclick=async()=>{
      button.disabled=true
      button.textContent='正在发布…'
      try{
        const response=await fetch(location.origin+'/publish/'+button.dataset.id,{method:'POST',headers:{'X-Yard':'publish'}})
        const message=await response.text()
        button.textContent=response.ok?'已发布 · 再次更新':message
        button.title=message
      }catch{ button.textContent='连接中断，请核对发布状态' }
      finally{button.disabled=false}
    }
  }
  const cards = [...document.querySelectorAll('.card')];
  const chips = [...document.querySelectorAll('.chip')];
  const search = document.getElementById('q');
  const empty = document.getElementById('empty');
  let category = 'all';
  function apply() {
    const keyword = search.value.trim().toLowerCase();
    let visible = 0;
    for (const card of cards) {
      const okCat = category === 'all' || card.dataset.cat === category;
      const okKey = !keyword || card.dataset.key.includes(keyword);
      const show = okCat && okKey;
      card.hidden = !show;
      if (show) visible++;
    }
    empty.hidden = visible !== 0;
  }
  search.addEventListener('input', apply);
  for (const chip of chips) {
    chip.addEventListener('click', () => {
      chips.forEach((item) => item.classList.toggle('on', item === chip));
      category = chip.dataset.cat;
      apply();
    });
  }
</script>
</body>
</html>
`;

for (const file of ["zhi-mark.png", "zhi-signature.png"]) {
  fs.copyFileSync(path.join(__dirname, "brand", file), path.join(outputDir, file));
}
fs.writeFileSync(path.join(outputDir, "index.html"), html, "utf8");
console.log(JSON.stringify({ sites: sites.length, totalMB, categories, out: path.join(outputDir, "index.html") }, null, 2));
