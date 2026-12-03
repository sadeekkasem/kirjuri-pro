// سجل استهلاك الذكاء الاصطناعي محلياً — المزوّدان لا يتيحان معرفة الرصيد عبر المفتاح
const { all, get, run } = require('./store');
const { costOf } = require('./providers');

const SCHEMA = `CREATE TABLE IF NOT EXISTS ai_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT DEFAULT (datetime('now')),
  provider TEXT, model TEXT, client_id INTEGER, file TEXT,
  input_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0,
  cost_usd REAL, ok INTEGER DEFAULT 1, error TEXT
);`;

function ensure(store) { store.master.exec(SCHEMA); }

function logUsage(store, { provider, model, clientId, file, usage, ok, error }) {
  ensure(store);
  const cost = costOf(model, usage || {}, { geminiTier: store.getSetting('gemini_tier', 'free') });
  store.withMaster((db) => run(db, 'INSERT INTO ai_usage(provider,model,client_id,file,input_tokens,output_tokens,cost_usd,ok,error) VALUES(?,?,?,?,?,?,?,?,?)',
    [provider, model, clientId || null, file || null, usage?.input || 0, usage?.output || 0, cost, ok ? 1 : 0, error || null]));
}

function monthStats(store, month = new Date().toISOString().slice(0, 7)) {
  ensure(store);
  const where = "WHERE substr(ts,1,7)=?";
  const tot = get(store.master, `SELECT COUNT(*) requests, COALESCE(SUM(ok),0) ok_count, COALESCE(SUM(input_tokens),0) input, COALESCE(SUM(output_tokens),0) output, COALESCE(SUM(cost_usd),0) cost, SUM(cost_usd IS NULL) unpriced FROM ai_usage ${where}`, [month]);
  const byProvider = all(store.master, `SELECT provider, model, COUNT(*) requests, SUM(input_tokens) input, SUM(output_tokens) output, COALESCE(SUM(cost_usd),0) cost FROM ai_usage ${where} GROUP BY provider, model`, [month]);
  const byDay = all(store.master, `SELECT substr(ts,1,10) day, COUNT(*) requests, COALESCE(SUM(cost_usd),0) cost FROM ai_usage ${where} GROUP BY day ORDER BY day`, [month]);
  const recent = all(store.master, 'SELECT * FROM ai_usage ORDER BY id DESC LIMIT 30');
  const budget = Number(store.getSetting('ai_budget_usd', '0')) || 0;
  const pct = budget > 0 ? Math.min(999, (tot.cost / budget) * 100) : null;
  return { month, ...tot, budget, remaining: budget > 0 ? budget - tot.cost : null, pct, byProvider, byDay, recent, avgPerDoc: tot.ok_count ? tot.cost / tot.ok_count : 0 };
}

// هل نوقف القراءة لأن الميزانية نفدت؟
function overBudget(store) {
  if (store.getSetting('ai_stop_on_budget', '0') !== '1') return false;
  const s = monthStats(store);
  return s.budget > 0 && s.cost >= s.budget;
}

module.exports = { logUsage, monthStats, overBudget };
