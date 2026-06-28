const $ = s => document.querySelector(s);
let current = null;

function toast(msg, ms = 2200) {
  const t = $("#toast"); t.textContent = msg; t.classList.remove("hidden");
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.add("hidden"), ms);
}
async function api(path, opts) {
  const r = await fetch(path, opts);
  const d = await r.json();
  if (!r.ok || d.error) throw new Error(d.error || "エラー");
  return d;
}

async function loadStatus() {
  const s = await api("/api/status");
  $("#status").textContent = s.hasKey ? `モデル: ${s.model}` : "⚠ APIキー未設定（_app/.env）";
}
async function loadCompanies() {
  const list = await api("/api/companies");
  const box = $("#companyList"); box.innerHTML = "";
  list.forEach(c => {
    const el = document.createElement("div");
    el.className = "co";
    el.innerHTML = `<div class="nm">${c.name}</div><div class="meta">素材 ${c.materials}・求人票 ${c.outputs}</div>`;
    el.onclick = () => selectCompany(c.name, el);
    box.appendChild(el);
  });
}
async function selectCompany(name, el) {
  current = name;
  document.querySelectorAll(".co").forEach(x => x.classList.remove("active"));
  el?.classList.add("active");
  $("#empty").classList.add("hidden");
  $("#detail").classList.remove("hidden");
  $("#coName").textContent = name;
  $("#chat").innerHTML = "";
  await refreshDetail();
}
async function refreshDetail() {
  const d = await api("/api/company?name=" + encodeURIComponent(current));
  const ml = $("#materials"); ml.innerHTML = "";
  if (!d.materials.length) ml.innerHTML = '<li class="none">素材がありません</li>';
  d.materials.forEach(m => {
    const li = document.createElement("li");
    li.innerHTML = `<span>${m.name}</span><span class="sz">${(m.size/1024).toFixed(1)} KB</span>`;
    ml.appendChild(li);
  });
  const sel = $("#outputSel"); sel.innerHTML = "";
  if (!d.outputs.length) {
    sel.innerHTML = '<option value="">（まだありません）</option>';
    $("#preview").innerHTML = '<div class="placeholder">「求人票を生成」を押すと作成されます</div>';
  } else {
    d.outputs.forEach(o => {
      const op = document.createElement("option"); op.value = o.name;
      op.textContent = o.name + (o.pdf ? "（PDF有）" : ""); sel.appendChild(op);
    });
    sel.value = d.outputs[0].name;
    await loadOutput();
  }
}
async function loadOutput() {
  const file = $("#outputSel").value;
  if (!file) return;
  const d = await api(`/api/output?name=${encodeURIComponent(current)}&file=${encodeURIComponent(file)}`);
  $("#preview").innerHTML = d.html || '<div class="placeholder">空のファイルです</div>';
}

$("#genBtn").onclick = async () => {
  if (!current) return;
  const btn = $("#genBtn"); btn.disabled = true;
  const old = btn.innerHTML; btn.innerHTML = '<span class="spin"></span>生成中…';
  try {
    const d = await api("/api/generate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ company: current }) });
    toast("求人票を生成しました");
    await refreshDetail();
    $("#outputSel").value = d.file; await loadOutput();
  } catch (e) { toast("エラー: " + e.message, 4000); }
  finally { btn.disabled = false; btn.innerHTML = old; }
};
$("#outputSel").onchange = loadOutput;
$("#pdfBtn").onclick = async () => {
  const file = $("#outputSel").value; if (!file) return toast("求人票がありません");
  const btn = $("#pdfBtn"); btn.disabled = true; const old = btn.textContent; btn.innerHTML = '<span class="spin"></span>作成中…';
  try {
    const d = await api("/api/pdf", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ company: current, file }) });
    toast("PDF作成: " + d.pdf); await refreshDetail(); $("#outputSel").value = file;
  } catch (e) { toast("エラー: " + e.message, 4000); }
  finally { btn.disabled = false; btn.textContent = old; }
};
async function doAsk() {
  const q = $("#question").value.trim(); if (!q || !current) return;
  const chat = $("#chat");
  const qb = document.createElement("div"); qb.className = "bubble q"; qb.textContent = q; chat.appendChild(qb);
  $("#question").value = "";
  const ab = document.createElement("div"); ab.className = "bubble a"; ab.innerHTML = '<span class="spin"></span>回答中…'; chat.appendChild(ab);
  chat.scrollTop = chat.scrollHeight;
  try {
    const d = await api("/api/ask", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ company: current, question: q, record: $("#record").checked }) });
    ab.textContent = d.answer;
    if ($("#record").checked) toast("FAQに記録しました");
  } catch (e) { ab.textContent = "エラー: " + e.message; }
  chat.scrollTop = chat.scrollHeight;
}
$("#askBtn").onclick = doAsk;
$("#question").addEventListener("keydown", e => { if (e.key === "Enter") doAsk(); });

loadStatus(); loadCompanies();
