// 求人票生成アプリ — ローカルMVP
// 親フォルダ（求人票管理）の会社データを読み書きし、Claude APIで求人票生成・Q&Aを行う。
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import os from "node:os";
import Anthropic from "@anthropic-ai/sdk";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");        // = 求人票管理/
const PUBLIC = path.join(__dirname, "public");
const PORT = 5178;
const MODEL = "claude-opus-4-8";
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

// ---- .env 読み込み（ANTHROPIC_API_KEY） ----
(() => {
  const envPath = path.join(__dirname, ".env");
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
})();

const hasKey = !!process.env.ANTHROPIC_API_KEY;
const client = hasKey ? new Anthropic() : null;

// ---- ユーティリティ ----
const TEXT_EXT = new Set([".txt", ".md", ".csv", ".json"]);
function safeUnder(rel) {
  const p = path.resolve(ROOT, rel);
  if (p !== ROOT && !p.startsWith(ROOT + path.sep)) throw new Error("path escape");
  return p;
}
function listCompanies() {
  return fs.readdirSync(ROOT, { withFileTypes: true })
    .filter(d => d.isDirectory() && !d.name.startsWith("_") && !d.name.startsWith("."))
    .filter(d => fs.existsSync(path.join(ROOT, d.name, "01_素材")))
    .map(d => {
      const matDir = path.join(ROOT, d.name, "01_素材");
      const outDir = path.join(ROOT, d.name, "02_完成");
      const materials = fs.existsSync(matDir) ? fs.readdirSync(matDir).filter(f => !f.startsWith(".")) : [];
      const outputs = fs.existsSync(outDir)
        ? fs.readdirSync(outDir).filter(f => f.endsWith(".md")) : [];
      return { name: d.name, materials: materials.length, outputs: outputs.length };
    });
}
function companyDetail(name) {
  const base = safeUnder(name);
  const matDir = path.join(base, "01_素材");
  const outDir = path.join(base, "02_完成");
  const materials = fs.existsSync(matDir)
    ? fs.readdirSync(matDir).filter(f => !f.startsWith(".")).map(f => ({
        name: f, size: fs.statSync(path.join(matDir, f)).size
      })) : [];
  const outputs = fs.existsSync(outDir)
    ? fs.readdirSync(outDir).filter(f => f.endsWith(".md")).map(f => ({
        name: f, pdf: fs.existsSync(path.join(outDir, f.replace(/\.md$/, ".pdf")))
      })) : [];
  const faq = fs.existsSync(path.join(base, "質疑応答.md"));
  return { name, materials, outputs, faq };
}
function readMaybe(p) { try { return fs.readFileSync(p, "utf8"); } catch { return ""; } }

// 素材を Claude に渡す content ブロックへ変換（テキスト＋PDFのbase64）
function buildMaterialBlocks(name) {
  const matDir = path.join(safeUnder(name), "01_素材");
  const blocks = [];
  if (!fs.existsSync(matDir)) return blocks;
  for (const f of fs.readdirSync(matDir).filter(x => !x.startsWith("."))) {
    const fp = path.join(matDir, f);
    const ext = path.extname(f).toLowerCase();
    if (TEXT_EXT.has(ext)) {
      blocks.push({ type: "text", text: `===== 素材ファイル: ${f} =====\n${readMaybe(fp)}` });
    } else if (ext === ".pdf") {
      const data = fs.readFileSync(fp).toString("base64");
      blocks.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data }, title: f });
    }
  }
  return blocks;
}

// ---- Markdown -> HTML（求人票プレビュー / PDF 用） ----
function esc(s){return s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");}
function inline(s){
  s = esc(s).replace(/\*\*(.+?)\*\*/g,"<strong>$1</strong>");
  s = s.replace(/要確認/g,'<span class="req">要確認</span>');
  s = s.replace(/【募集停止中】/g,'<span class="stop">【募集停止中】</span>');
  return s;
}
function mdToHtml(md){
  const lines = md.split("\n"); const out=[]; let i=0, firstH1=true;
  while(i<lines.length){
    const ln=lines[i];
    if(ln.trim().startsWith("|") && i+1<lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i+1])){
      const head=ln.trim().replace(/^\||\|$/g,"").split("|").map(c=>c.trim());
      out.push("<table><tr>"+head.map(c=>`<th>${inline(c)}</th>`).join("")+"</tr>");
      i+=2;
      while(i<lines.length && lines[i].trim().startsWith("|")){
        const cells=lines[i].trim().replace(/^\||\|$/g,"").split("|").map(c=>c.trim());
        out.push("<tr>"+cells.map(c=>`<td>${inline(c)}</td>`).join("")+"</tr>"); i++;
      }
      out.push("</table>"); continue;
    }
    if(ln.trimStart().startsWith(">")){
      const buf=[];
      while(i<lines.length && lines[i].trimStart().startsWith(">")){ buf.push(lines[i].trimStart().slice(1).trim()); i++; }
      out.push(`<div class="quote">${buf.map(inline).join("<br>")}</div>`); continue;
    }
    if(/^\s*-\s+/.test(ln)){
      out.push("<ul>");
      while(i<lines.length && /^\s*-\s+/.test(lines[i])){ out.push(`<li>${inline(lines[i].replace(/^\s*-\s+/,""))}</li>`); i++; }
      out.push("</ul>"); continue;
    }
    if(ln.startsWith("# ")){ const t=inline(ln.slice(2).trim());
      out.push(firstH1?`<div class="head"><div class="ti">${t}</div></div>`:`<h2>${t}</h2>`); firstH1=false; i++; continue; }
    if(ln.startsWith("## ")){ out.push(`<h2>${inline(ln.slice(3).trim())}</h2>`); i++; continue; }
    if(ln.startsWith("### ")){ out.push(`<h3>${inline(ln.slice(4).trim())}</h3>`); i++; continue; }
    if(ln.trim()==="---"){ out.push("<hr>"); i++; continue; }
    if(ln.trim()===""){ i++; continue; }
    if(ln.trim().startsWith("_") && ln.trim().endsWith("_")){ out.push(`<p class="muted">${inline(ln.trim().replace(/^_|_$/g,""))}</p>`); i++; continue; }
    out.push(`<p>${inline(ln.trim())}</p>`); i++;
  }
  return out.join("");
}
const PDF_CSS = `@page{size:A4;margin:15mm 13mm}*{box-sizing:border-box}body{font-family:"Hiragino Kaku Gothic ProN","Hiragino Sans","Yu Gothic",sans-serif;color:#1f2937;font-size:10.5pt;line-height:1.7;margin:0}.head{background:#0f3d5c;color:#fff;padding:16px 20px;border-radius:8px}.head .ti{font-size:15.5pt;font-weight:700}h2{font-size:11.5pt;color:#0f3d5c;margin:20px 0 7px;border-left:5px solid #1d6fa5;padding-left:10px}h3{font-size:10.5pt;color:#15486b;margin:12px 0 4px}table{width:100%;border-collapse:collapse;margin:6px 0}th,td{border:1px solid #d7dee5;padding:6px 9px;vertical-align:top;text-align:left}th{background:#eef4f8;font-weight:600}ul{margin:4px 0;padding-left:1.2em}li{margin:2px 0}.quote{background:#f7f9fb;border:1px solid #d7dee5;border-left:5px solid #1d6fa5;border-radius:6px;padding:10px 14px;margin:6px 0;font-size:10pt}.muted{color:#6b7280;font-size:8.5pt;border-top:1px solid #e5e7eb;padding-top:8px;margin-top:14px}hr{border:none;border-top:1px solid #e5e7eb;margin:14px 0}.req{background:#fff7ed;color:#b45309;border:1px solid #fdba74;border-radius:3px;padding:0 5px;font-size:9pt;font-weight:600}.stop{background:#fef2f2;color:#b91c1c;border:1px solid #fca5a5;border-radius:3px;padding:0 5px;font-weight:700}p{margin:5px 0}`;

// ---- Claude 呼び出し ----
async function callClaude({ system, content, maxTokens = 16000 }) {
  if (!client) throw new Error("ANTHROPIC_API_KEY が未設定です（_app/.env に設定してください）");
  const res = await client.messages.create({
    model: MODEL,
    max_tokens: maxTokens,
    thinking: { type: "adaptive" },
    system,
    messages: [{ role: "user", content }],
  });
  return res.content.filter(b => b.type === "text").map(b => b.text).join("\n").trim();
}

async function generate(name) {
  const rules = readMaybe(path.join(ROOT, "_ルール.md"));
  const template = readMaybe(path.join(ROOT, "_テンプレート", "求人票フォーマット.md"));
  const system =
`あなたは人材紹介会社の求人票作成アシスタントです。以下のルールとフォーマットに厳密に従って求人票を作成します。

# 生成ルール
${rules}

# 求人票フォーマット
${template}

# 出力の決まり
- 出力は求人票本文（Markdown）のみ。前置き・後書き・説明文は書かない。
- フォーマットの構成に従う。素材に無い情報は創作せず「要確認」と明記する。
- 複数の募集ポジションがある場合は、ポジションごとに「---」で区切って続けて出力する。
- 末尾に「生成元素材」と「要確認リスト」を付ける。`;
  const blocks = buildMaterialBlocks(name);
  if (blocks.length === 0) throw new Error("01_素材 に素材がありません");
  const content = [
    { type: "text", text: `会社名「${name}」の求人票を、以下の素材から作成してください。` },
    ...blocks,
  ];
  const md = await callClaude({ system, content });
  const outDir = path.join(safeUnder(name), "02_完成");
  fs.mkdirSync(outDir, { recursive: true });
  const file = "求人票.md";
  fs.writeFileSync(path.join(outDir, file), md, "utf8");
  return { file, md, html: mdToHtml(md) };
}

async function ask(name, question, record) {
  const matBlocks = buildMaterialBlocks(name);
  const outDir = path.join(safeUnder(name), "02_完成");
  let outputs = "";
  if (fs.existsSync(outDir)) {
    for (const f of fs.readdirSync(outDir).filter(x => x.endsWith(".md"))) {
      outputs += `\n===== 求人票: ${f} =====\n${readMaybe(path.join(outDir, f))}`;
    }
  }
  const system =
`あなたは人材紹介会社のRA（リクルーティングアドバイザー）の補佐です。求職者・社内からの質問に、提供された素材と求人票に基づいて事実ベースで回答します。
- 回答は素材・求人票に書かれた事実のみ。推測で答えない。
- 参照した根拠（ファイル名や該当箇所）を一言添える。
- データに無い／不確かなことは「要確認（→企業に確認）」と明示する。
- 簡潔に、わかりやすく回答する。`;
  const content = [
    { type: "text", text: `会社「${name}」についての質問です。\n\n【質問】${question}\n\n以下が参照可能な情報です。` },
    ...matBlocks,
    { type: "text", text: outputs || "（求人票はまだありません）" },
  ];
  const answer = await callClaude({ system, content, maxTokens: 4000 });

  if (record) {
    const faqPath = path.join(safeUnder(name), "質疑応答.md");
    const today = new Date().toISOString().slice(0, 10);
    let body = readMaybe(faqPath);
    if (!body) body = `# 質疑応答（FAQ）｜${name}\n\nRAが代わりに回答するためのQ&A集。\n\n---\n`;
    const entry = `\n## Q. ${question}\n- **A.** ${answer.replace(/\n/g, " ")}\n- 更新日：${today}\n`;
    const idx = body.indexOf("---");
    body = idx >= 0 ? body.slice(0, idx + 3) + entry + body.slice(idx + 3) : body + entry;
    fs.writeFileSync(faqPath, body, "utf8");
  }
  return { answer };
}

function makePdf(name, file) {
  return new Promise((resolve, reject) => {
    const mdPath = path.join(safeUnder(name), "02_完成", file);
    if (!fs.existsSync(mdPath)) return reject(new Error("ファイルがありません"));
    const html = `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><style>${PDF_CSS}</style></head><body>${mdToHtml(readMaybe(mdPath))}</body></html>`;
    const tmp = path.join(os.tmpdir(), `kyujin_${Date.now()}.html`);
    fs.writeFileSync(tmp, html, "utf8");
    const pdfPath = mdPath.replace(/\.md$/, ".pdf");
    execFile(CHROME, ["--headless", "--disable-gpu", "--no-pdf-header-footer", `--print-to-pdf=${pdfPath}`, `file://${tmp}`],
      (err) => { fs.unlink(tmp, () => {}); if (err) reject(err); else resolve({ pdf: path.relative(ROOT, pdfPath) }); });
  });
}

// ---- HTTP ----
function send(res, code, data, type = "application/json") {
  const body = type === "application/json" ? JSON.stringify(data) : data;
  res.writeHead(code, { "Content-Type": type + "; charset=utf-8" });
  res.end(body);
}
function body(req) {
  return new Promise(r => { let d = ""; req.on("data", c => d += c); req.on("end", () => { try { r(JSON.parse(d || "{}")); } catch { r({}); } }); });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  try {
    // 静的ファイル
    if (req.method === "GET" && (url.pathname === "/" || url.pathname.match(/\.(html|css|js)$/))) {
      const f = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      const fp = path.join(PUBLIC, f);
      if (fp.startsWith(PUBLIC) && fs.existsSync(fp)) {
        const t = f.endsWith(".css") ? "text/css" : f.endsWith(".js") ? "text/javascript" : "text/html";
        return send(res, 200, fs.readFileSync(fp, "utf8"), t);
      }
      return send(res, 404, "not found", "text/plain");
    }
    if (url.pathname === "/api/status") return send(res, 200, { hasKey, model: MODEL });
    if (url.pathname === "/api/companies") return send(res, 200, listCompanies());
    if (url.pathname === "/api/company") return send(res, 200, companyDetail(url.searchParams.get("name")));
    if (url.pathname === "/api/output") {
      const name = url.searchParams.get("name"), file = url.searchParams.get("file");
      const md = readMaybe(path.join(safeUnder(name), "02_完成", file));
      return send(res, 200, { md, html: mdToHtml(md) });
    }
    if (req.method === "POST" && url.pathname === "/api/generate") {
      const b = await body(req); return send(res, 200, await generate(b.company));
    }
    if (req.method === "POST" && url.pathname === "/api/ask") {
      const b = await body(req); return send(res, 200, await ask(b.company, b.question, !!b.record));
    }
    if (req.method === "POST" && url.pathname === "/api/pdf") {
      const b = await body(req); return send(res, 200, await makePdf(b.company, b.file));
    }
    return send(res, 404, { error: "not found" });
  } catch (e) {
    return send(res, 500, { error: String(e.message || e) });
  }
});
server.listen(PORT, () => {
  console.log(`\n  求人票アプリ起動 → http://localhost:${PORT}`);
  console.log(`  APIキー: ${hasKey ? "OK" : "未設定（_app/.env に ANTHROPIC_API_KEY を設定してください）"}\n`);
});
