/*
 * Ponte do Kidiversão — Cloudflare Worker
 *
 * Deixa o Claude ler e gravar os dados do app (coletas, despesas, compras…)
 * sem ter nenhuma chave do Firebase. A ponte entra no app como o usuário
 * "claude" (criado em Ajustes → Acessos), então valem as mesmas regras de
 * segurança do app. Ela só mexe nas coleções do Kidiversão; a coleção de
 * acessos (usuários e papéis) fica de fora.
 *
 * Segredos do Worker (Cloudflare → Worker → Settings → Variables and Secrets):
 *   SENHA_CLAUDE  senha do usuário "claude" no app
 *   TOKEN_PONTE   senha longa e aleatória; quem chama a ponte manda
 *                 "Authorization: Bearer <TOKEN_PONTE>"
 *
 * Rotas (todas exigem o TOKEN_PONTE):
 *   GET    /v1/<colecao>          lista todos os documentos
 *   GET    /v1/<colecao>/<id>     um documento
 *   POST   /v1/<colecao>          cria (id gerado) — corpo: objeto JSON
 *   PUT    /v1/<colecao>/<id>     grava o documento inteiro (mantém criadoPor/criadoEm…)
 *   PATCH  /v1/<colecao>/<id>     altera só os campos enviados
 *   DELETE /v1/<colecao>/<id>     apaga e devolve o que foi apagado
 */

const PROJETO = 'controle-kidiversao';
// Chave pública do app web (a mesma do firebase-config.js; não é segredo).
const API_KEY = 'AIzaSyBn_CI4M3EVj0bLR3r0SyYnFbRBpHFe8JY';
const EMAIL = 'claude@kidiversao.app';
const COLECOES = ['maquinas', 'produtos', 'compras', 'vendas', 'config', 'cotacoes'];
const MANTER = ['criadoPor', 'criadoPorEmail', 'criadoEm', 'soEstoque', 'cotacaoId'];
const BASE = `https://firestore.googleapis.com/v1/projects/${PROJETO}/databases/(default)/documents`;

/* ---------- conversão JSON <-> formato do Firestore ---------- */
export function paraFS(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(paraFS) } };
  if (typeof v === 'object') return { mapValue: { fields: campos(v) } };
  throw new Error('Tipo não suportado: ' + typeof v);
}
function campos(o) {
  const f = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) f[k] = paraFS(v);
  return f;
}
export function deFS(v) {
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('stringValue' in v) return v.stringValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(deFS);
  if ('mapValue' in v) return deCampos(v.mapValue.fields || {});
  return null;
}
function deCampos(f) {
  const o = {};
  for (const [k, v] of Object.entries(f)) o[k] = deFS(v);
  return o;
}
const deDoc = d => ({ id: d.name.split('/').pop(), ...deCampos(d.fields || {}) });

/* ---------- login no Firebase como o usuário "claude" ---------- */
let sessao = null; // { token, uid, vence }
async function entrar(env) {
  if (sessao && Date.now() < sessao.vence) return sessao;
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${API_KEY}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: EMAIL, password: env.SENHA_CLAUDE, returnSecureToken: true }),
  });
  const j = await r.json();
  if (!r.ok) throw new Erro(502, 'Login do usuário claude falhou: ' + ((j.error && j.error.message) || r.status));
  sessao = { token: j.idToken, uid: j.localId, vence: Date.now() + (Number(j.expiresIn) - 300) * 1000 };
  return sessao;
}

class Erro extends Error {
  constructor(status, msg) { super(msg); this.status = status; }
}

async function fs(env, metodo, caminho, corpo) {
  const s = await entrar(env);
  const r = await fetch(BASE + caminho, {
    method: metodo,
    headers: { authorization: 'Bearer ' + s.token, 'content-type': 'application/json' },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  if (r.status === 404) return null;
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Erro(r.status === 403 ? 403 : 502, 'Firestore: ' + ((j.error && j.error.message) || r.status));
  return j;
}

async function listar(env, col) {
  const out = [];
  let pagina = '';
  do {
    const j = await fs(env, 'GET', `/${col}?pageSize=300${pagina ? '&pageToken=' + encodeURIComponent(pagina) : ''}`);
    for (const d of (j && j.documents) || []) out.push(deDoc(d));
    pagina = j && j.nextPageToken;
  } while (pagina);
  return out;
}
async function ler(env, col, id) {
  const d = await fs(env, 'GET', `/${col}/${encodeURIComponent(id)}`);
  return d ? deDoc(d) : null;
}
async function gravar(env, col, id, obj) {
  const d = await fs(env, 'PATCH', `/${col}/${encodeURIComponent(id)}`, { fields: campos(obj) });
  return deDoc(d);
}
async function alterar(env, col, id, obj) {
  const mask = Object.keys(obj).map(k => 'updateMask.fieldPaths=' + encodeURIComponent('`' + k.replace(/`/g, '\\`') + '`')).join('&');
  const d = await fs(env, 'PATCH', `/${col}/${encodeURIComponent(id)}?${mask}&currentDocument.exists=true`, { fields: campos(obj) });
  if (!d) throw new Erro(404, 'Documento não existe.');
  return deDoc(d);
}

const novoId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const agora = () => new Date().toISOString();

function igual(a, b) {
  const x = new TextEncoder().encode(String(a)), y = new TextEncoder().encode(String(b));
  if (x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}
const json = (dados, status = 200) =>
  new Response(JSON.stringify(dados, null, 1), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

async function corpoObj(req) {
  let o;
  try { o = await req.json(); } catch { throw new Erro(400, 'Corpo precisa ser um objeto JSON.'); }
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Erro(400, 'Corpo precisa ser um objeto JSON.');
  delete o.id;
  return o;
}

export async function tratar(req, env) {
  const url = new URL(req.url);
  if (url.pathname === '/' || url.pathname === '/saude') return json({ ok: true, servico: 'ponte-kidiversao' });

  if (!env.TOKEN_PONTE || !env.SENHA_CLAUDE) throw new Erro(500, 'Faltam os segredos TOKEN_PONTE e/ou SENHA_CLAUDE no Worker.');
  const auth = req.headers.get('authorization') || '';
  if (!auth.startsWith('Bearer ') || !igual(auth.slice(7), env.TOKEN_PONTE)) throw new Erro(401, 'Não autorizado.');

  const m = url.pathname.match(/^\/v1\/([a-z]+)(?:\/([^/]+))?\/?$/);
  if (!m) throw new Erro(404, 'Rota não encontrada.');
  const col = m[1], id = m[2] ? decodeURIComponent(m[2]) : null;
  if (!COLECOES.includes(col)) throw new Erro(403, 'Coleção não permitida: ' + col);
  const s = await entrar(env);

  switch (req.method) {
    case 'GET':
      if (!id) return json(await listar(env, col));
      { const d = await ler(env, col, id); if (!d) throw new Erro(404, 'Documento não existe.'); return json(d); }
    case 'POST': {
      if (id) throw new Erro(405, 'Use POST /v1/<colecao> (sem id) ou PUT com id.');
      const o = await corpoObj(req);
      o.atualizado = agora(); o.origem = 'claude';
      if (col === 'vendas') { o.criadoPor = s.uid; o.criadoPorEmail = EMAIL; o.criadoEm = o.atualizado; }
      return json(await gravar(env, col, novoId(), o), 201);
    }
    case 'PUT': {
      if (!id) throw new Erro(405, 'PUT precisa de id.');
      const o = await corpoObj(req);
      const antes = await ler(env, col, id);
      if (antes) for (const k of MANTER) if (antes[k] != null && o[k] == null) o[k] = antes[k];
      if (!antes && col === 'vendas') { o.criadoPor = s.uid; o.criadoPorEmail = EMAIL; o.criadoEm = agora(); }
      o.atualizado = agora(); o.origem = 'claude';
      return json(await gravar(env, col, id, o), antes ? 200 : 201);
    }
    case 'PATCH': {
      if (!id) throw new Erro(405, 'PATCH precisa de id.');
      const o = await corpoObj(req);
      o.atualizado = agora(); o.origem = 'claude';
      return json(await alterar(env, col, id, o));
    }
    case 'DELETE': {
      if (!id) throw new Erro(405, 'DELETE precisa de id.');
      const antes = await ler(env, col, id);
      if (!antes) throw new Erro(404, 'Documento não existe.');
      await fs(env, 'DELETE', `/${col}/${encodeURIComponent(id)}`);
      return json({ apagado: antes });
    }
    default:
      throw new Erro(405, 'Método não permitido.');
  }
}

export default {
  async fetch(req, env) {
    try {
      return await tratar(req, env);
    } catch (e) {
      return json({ erro: e.message || String(e) }, e.status || 500);
    }
  },
};
