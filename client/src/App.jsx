import { useCallback, useEffect, useState } from "react";
import { api, setUnauthorizedHandler } from "./api.js";
import "./App.css";

/* ---------- helpers ---------- */
const peso = (n) => new Intl.NumberFormat("en-PH", { style: "currency", currency: "PHP" }).format(n);
const POST_STATUS = { O: "Open", R: "Reserved", S: "Sold", C: "Closed" };
const OFFER_STATUS = { P: "Waiting", A: "Accepted", D: "Declined" };
const SALE_STATUS = { W: "Waiting for payment", D: "Done", C: "Cancelled" };
const PAY = { C: "Cash on delivery", E: "E-wallet" };
const DELIVERY = { P: "Buyer picks up", D: "Delivery" };
const LANGS = ["Filipino", "English", "Cebuano", "Ilocano", "Ilonggo"];
const today = () => new Date().toISOString().slice(0, 10);

function verdictOf(offer, market) {
  const r = offer / market;
  return r < 0.9 ? "low" : r <= 1.1 ? "fair" : "good";
}
const VERDICT = {
  low: ["Low", "Below the market price. You can ask for more."],
  fair: ["Fair", "Close to the market price."],
  good: ["Good", "Above the market price. A good offer!"],
};

function useLoad(fn, deps = []) {
  const [s, setS] = useState({ loading: true, data: null, error: null });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const load = useCallback(() => {
    setS((x) => ({ ...x, loading: true, error: null }));
    fn().then((data) => setS({ loading: false, data, error: null })).catch((error) => setS({ loading: false, data: null, error }));
  }, deps);
  useEffect(() => { load(); }, [load]);
  return { ...s, reload: load };
}

/* ---------- small pieces ---------- */
const Logo = () => (
  <span className="logo" aria-label="FarmPrice">
    <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true">
      <circle cx="16" cy="16" r="16" fill="#2F6B3A" />
      <path d="M16 25v-9" stroke="#FBF7F0" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M16 16c0-4.2-2.6-6.6-7-6.6 0 4.4 2.6 6.6 7 6.6z" fill="#FBF7F0" />
      <path d="M16 18.5c0-3.6 2.2-5.8 6.4-5.8 0 3.8-2.2 5.8-6.4 5.8z" fill="#E9B44C" />
    </svg>
    <span>FarmPrice</span>
  </span>
);

const Alert = ({ kind = "error", children }) => (children ? <p className={"alert " + kind} role={kind === "error" ? "alert" : "status"}>{children}</p> : null);

function Field({ label, id, error, hint, children }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && !error && <span className="hint">{hint}</span>}
      {error && <span className="err" id={id + "-err"}>{error}</span>}
    </div>
  );
}

function Loading({ state, empty, children }) {
  if (state.loading && !state.data) return <p className="muted">Loading…</p>;
  if (state.error) return <Alert>{state.error.message}</Alert>;
  return empty ? <p className="muted">{empty}</p> : children;
}

/* ---------- prices (public data from the database) ---------- */
function PriceList({ prices, selected, onSelect }) {
  const mark = { up: "↑", down: "↓", same: "–" };
  const label = { up: "Price going up", down: "Price going down", same: "Price is steady" };
  return (
    <ul className="crop-list">
      {prices.map((p) => (
        <li key={p.cropId}>
          <button type="button" className={"crop-row" + (selected === p.cropId ? " active" : "")} aria-pressed={selected === p.cropId} onClick={() => onSelect?.(p.cropId)}>
            <span className="crop-name">{p.crop}</span>
            <span className="crop-price">{peso(p.price)} <small>per kilo</small></span>
            <span className={"trend " + p.trend} role="img" aria-label={label[p.trend]}>{mark[p.trend]}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function PricesPanel() {
  const st = useLoad(() => api.get("/prices"));
  const [sel, setSel] = useState(null);
  const [trader, setTrader] = useState("");
  const prices = st.data?.prices ?? [];
  const cur = prices.find((p) => p.cropId === sel) ?? prices[0];
  const n = parseFloat(trader);
  const v = cur && n > 0 ? verdictOf(n, cur.price) : null;
  return (
    <div className="panel two-col">
      <div>
        <h2>Today’s prices</h2>
        <Loading state={st} empty={!st.loading && !st.error && prices.length === 0 ? "No prices yet." : null}>
          <PriceList prices={prices} selected={cur?.cropId} onSelect={setSel} />
          {cur?.stale && <p className="tiny warn"><strong>This price is more than 7 days old.</strong></p>}
        </Loading>
      </div>
      <div className="card">
        <h3>Fair Price Check</h3>
        <Field label={`Trader’s offer for ${cur?.crop ?? "your crop"} (₱ per kilo)`} id="trader">
          <input id="trader" type="number" inputMode="decimal" min="0" step="0.01" placeholder="35" value={trader} onChange={(e) => setTrader(e.target.value)} />
        </Field>
        <div className={"verdict " + (v || "none")} role="status">
          {v ? (<><strong>{VERDICT[v][0]}</strong><span>{VERDICT[v][1]}</span></>) : <span>Type the price a trader offers you.</span>}
        </div>
      </div>
    </div>
  );
}

/* ---------- farmer ---------- */
function SellPanel({ onDone }) {
  const crops = useLoad(() => api.get("/crops"));
  const [f, setF] = useState({ cropId: "", cropName: "", kilos: "", askPrice: "", readyDate: today() });
  const [err, setErr] = useState({ fields: {}, msg: "" });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const other = f.cropId === "other";
  const ready = f.kilos && (other ? f.cropName.trim().length >= 2 : f.cropId);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr({ fields: {}, msg: "" });
    try {
      await api.post("/posts", {
        ...(other ? { cropName: f.cropName } : { cropId: Number(f.cropId) }),
        kilos: Number(f.kilos),
        ...(f.askPrice ? { askPrice: Number(f.askPrice) } : {}),
        readyDate: f.readyDate,
      });
      onDone();
    } catch (x) { setErr({ fields: x.fields, msg: x.message }); } finally { setBusy(false); }
  };
  return (
    <div className="panel narrow">
      <h2>Post your harvest</h2>
      <form className="card form" onSubmit={submit} noValidate>
        <Alert>{Object.keys(err.fields).length ? "" : err.msg}</Alert>
        <Field label="Crop" id="cropId" error={err.fields.cropId}>
          <select id="cropId" required value={f.cropId} onChange={set("cropId")}>
            <option value="">Choose a crop</option>
            {(crops.data?.crops ?? []).map((c) => (<option key={c.id} value={c.id}>{c.name}</option>))}
            <option value="other">Other crop (type its name)</option>
          </select>
        </Field>
        {other && (
          <Field label="Name of your crop" id="cropName" error={err.fields.cropName} hint="For example: Rice, Banana, Okra, Camote">
            <input id="cropName" maxLength={30} value={f.cropName} onChange={set("cropName")} />
          </Field>
        )}
        <Field label="Kilos" id="kilos" error={err.fields.kilos}>
          <input id="kilos" type="number" inputMode="decimal" min="0.01" step="0.01" required value={f.kilos} onChange={set("kilos")} />
        </Field>
        <Field label="Your asking price per kilo (optional)" id="askPrice" error={err.fields.askPrice}>
          <input id="askPrice" type="number" inputMode="decimal" min="0.01" step="0.01" value={f.askPrice} onChange={set("askPrice")} />
        </Field>
        <Field label="Ready on" id="readyDate" error={err.fields.readyDate}>
          <input id="readyDate" type="date" required value={f.readyDate} onChange={set("readyDate")} />
        </Field>
        <button className="btn primary block" disabled={busy || !ready}>{busy ? "Posting…" : "Post my harvest"}</button>
      </form>
    </div>
  );
}

function HarvestCard({ post, onChange }) {
  const [open, setOpen] = useState(false);
  const offers = useLoad(() => (open ? api.get(`/posts/${post.id}/offers`) : Promise.resolve(null)), [open, post.id, post.status, post.pendingOffers]);
  const [msg, setMsg] = useState("");
  const act = async (fn) => {
    setMsg("");
    try { await fn(); onChange(); } catch (x) { setMsg(x.message); }
  };
  return (
    <li className="item">
      <div className="item-head">
        <strong>{post.crop}</strong>
        <span className={"pill " + post.status}>{POST_STATUS[post.status]}</span>
      </div>
      <p className="muted">{post.kilos} kg · ready {post.readyDate}{post.askPrice ? ` · asking ${peso(post.askPrice)}/kg` : ""}</p>
      <div className="row">
        {post.status === "O" && (
          <button className="btn ghost small" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide offers" : `See offers (${post.pendingOffers})`}</button>
        )}
        {post.status === "O" && <button className="btn quiet small" onClick={() => act(() => api.post(`/posts/${post.id}/close`))}>Close post</button>}
      </div>
      <Alert>{msg}</Alert>
      {open && post.status === "O" && (
        <Loading state={offers} empty={!offers.loading && !offers.error && offers.data?.offers.length === 0 ? "No offers yet." : null}>
          <ul className="sub-list">
            {(offers.data?.offers ?? []).map((o) => (
              <li key={o.id} className="sub">
                <div>
                  <strong>{o.business || o.firstName}</strong>{o.verified && <span className="tag green">✓ Verified</span>}
                  {o.avgRating && <span className="tiny"> · ★ {o.avgRating}</span>}
                  <div className="offer-price">{peso(o.price)} <small>per kilo · {o.kilos} kg · {PAY[o.payType]}</small></div>
                  <div className="tiny">Total {peso(o.price * o.kilos)} · {OFFER_STATUS[o.status]}</div>
                </div>
                {o.status === "P" && (
                  <div className="row">
                    <button className="btn primary small" onClick={() => act(() => api.post(`/offers/${o.id}/accept`, { delivery: "P" }))}>Accept</button>
                    <button className="btn quiet small" onClick={() => act(() => api.post(`/offers/${o.id}/decline`))}>Decline</button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Loading>
      )}
    </li>
  );
}

function HarvestsPanel() {
  const st = useLoad(() => api.get("/posts/mine"));
  return (
    <div className="panel">
      <h2>My harvests</h2>
      <Loading state={st} empty={!st.loading && !st.error && st.data?.posts.length === 0 ? "You have not posted a harvest yet." : null}>
        <ul className="list">{(st.data?.posts ?? []).map((p) => (<HarvestCard key={p.id} post={p} onChange={st.reload} />))}</ul>
      </Loading>
    </div>
  );
}

/* ---------- buyer ---------- */
function OfferForm({ post, onDone }) {
  const [f, setF] = useState({ price: post.askPrice ?? "", kilos: post.kilos, payType: "C" });
  const [err, setErr] = useState({ fields: {}, msg: "" });
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr({ fields: {}, msg: "" });
    try { await api.post(`/posts/${post.id}/offers`, { price: Number(f.price), kilos: Number(f.kilos), payType: f.payType }); onDone(); }
    catch (x) { setErr({ fields: x.fields, msg: x.message }); } finally { setBusy(false); }
  };
  return (
    <form className="inline-form" onSubmit={submit} noValidate>
      <Alert>{Object.keys(err.fields).length ? "" : err.msg}</Alert>
      <Field label="Your price per kilo (₱)" id={`p${post.id}`} error={err.fields.price}>
        <input id={`p${post.id}`} type="number" inputMode="decimal" min="0.01" step="0.01" required value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} />
      </Field>
      <Field label="Kilos you want" id={`k${post.id}`} error={err.fields.kilos}>
        <input id={`k${post.id}`} type="number" inputMode="decimal" min="0.01" step="0.01" required value={f.kilos} onChange={(e) => setF({ ...f, kilos: e.target.value })} />
      </Field>
      <Field label="Payment" id={`t${post.id}`} error={err.fields.payType}>
        <select id={`t${post.id}`} value={f.payType} onChange={(e) => setF({ ...f, payType: e.target.value })}>
          <option value="C">Cash on delivery</option>
          <option value="E">E-wallet</option>
        </select>
      </Field>
      <button className="btn primary small" disabled={busy || !f.price}>{busy ? "Sending…" : "Send offer"}</button>
    </form>
  );
}

function BrowsePanel() {
  const st = useLoad(() => api.get("/posts/open"));
  const [openId, setOpenId] = useState(null);
  return (
    <div className="panel">
      <h2>Harvests for sale</h2>
      <Loading state={st} empty={!st.loading && !st.error && st.data?.posts.length === 0 ? "No harvests are open right now." : null}>
        <ul className="list">
          {(st.data?.posts ?? []).map((p) => (
            <li key={p.id} className="item">
              <div className="item-head"><strong>{p.crop}</strong><span className="muted">{p.kilos} kg</span></div>
              <p className="muted">{p.farmerFirstName} · {p.town}, {p.province} · ready {p.readyDate}{p.askPrice ? ` · asking ${peso(p.askPrice)}/kg` : ""}</p>
              {p.alreadyOffered ? <span className="tag green">Offer sent</span> : (
                <button className="btn ghost small" aria-expanded={openId === p.id} onClick={() => setOpenId(openId === p.id ? null : p.id)}>{openId === p.id ? "Cancel" : "Make an offer"}</button>
              )}
              {openId === p.id && !p.alreadyOffered && <OfferForm post={p} onDone={() => { setOpenId(null); st.reload(); }} />}
            </li>
          ))}
        </ul>
      </Loading>
    </div>
  );
}

function MyOffersPanel() {
  const st = useLoad(() => api.get("/offers/mine"));
  return (
    <div className="panel">
      <h2>My offers</h2>
      <Loading state={st} empty={!st.loading && !st.error && st.data?.offers.length === 0 ? "You have not sent any offers yet." : null}>
        <ul className="list">
          {(st.data?.offers ?? []).map((o) => (
            <li key={o.id} className="item">
              <div className="item-head"><strong>{o.crop}</strong><span className={"pill " + o.status}>{OFFER_STATUS[o.status]}</span></div>
              <p className="muted">{peso(o.price)} per kilo · {o.kilos} kg · {PAY[o.payType]}</p>
            </li>
          ))}
        </ul>
      </Loading>
    </div>
  );
}

/* ---------- sales (both) ---------- */
function RatingForm({ saleId, onDone }) {
  const [score, setScore] = useState(5);
  const [comment, setComment] = useState("");
  const [msg, setMsg] = useState("");
  const submit = async (e) => {
    e.preventDefault(); setMsg("");
    try { await api.post(`/sales/${saleId}/rating`, { score, ...(comment ? { comment } : {}) }); onDone(); } catch (x) { setMsg(x.fields?.comment || x.message); }
  };
  return (
    <form className="inline-form" onSubmit={submit}>
      <Alert>{msg}</Alert>
      <Field label="Rate the buyer" id={`r${saleId}`}>
        <select id={`r${saleId}`} value={score} onChange={(e) => setScore(Number(e.target.value))}>
          {[5, 4, 3, 2, 1].map((n) => (<option key={n} value={n}>{"★".repeat(n)} ({n})</option>))}
        </select>
      </Field>
      <Field label="Short comment (optional)" id={`c${saleId}`}>
        <input id={`c${saleId}`} maxLength={100} value={comment} onChange={(e) => setComment(e.target.value)} />
      </Field>
      <button className="btn ghost small">Send rating</button>
    </form>
  );
}

function SalesPanel() {
  const st = useLoad(() => api.get("/sales/mine"));
  const [msg, setMsg] = useState("");
  const act = async (fn) => { setMsg(""); try { await fn(); st.reload(); } catch (x) { setMsg(x.message); } };
  return (
    <div className="panel">
      <h2>Sales</h2>
      <Alert>{msg}</Alert>
      <Loading state={st} empty={!st.loading && !st.error && st.data?.sales.length === 0 ? "No sales yet." : null}>
        <ul className="list">
          {(st.data?.sales ?? []).map((s) => (
            <li key={s.id} className="item">
              <div className="item-head"><strong>{s.crop} · {peso(s.total)}</strong><span className={"pill s" + s.status}>{SALE_STATUS[s.status]}</span></div>
              <p className="muted">{s.kilos} kg at {peso(s.price)}/kg · {PAY[s.payMethod]} · {DELIVERY[s.delivery]}</p>
              <p><span className="muted">{s.iAmFarmer ? "Buyer" : "Farmer"}: </span><strong>{s.other.business || s.other.name}</strong> · <a href={`tel:${s.other.phone}`}>{s.other.phone}</a></p>
              {s.rating && <p className="tiny">You rated this buyer {"★".repeat(s.rating)}</p>}
              <div className="row">
                {s.status === "W" && s.iAmFarmer && <button className="btn primary small" onClick={() => act(() => api.post(`/sales/${s.id}/confirm-paid`))}>I received the payment</button>}
                {s.status === "W" && <button className="btn quiet small" onClick={() => window.confirm("Cancel this sale?") && act(() => api.post(`/sales/${s.id}/cancel`))}>Cancel sale</button>}
              </div>
              {s.status === "D" && s.iAmFarmer && !s.rating && <RatingForm saleId={s.id} onDone={st.reload} />}
            </li>
          ))}
        </ul>
      </Loading>
    </div>
  );
}

/* ---------- logged-in app ---------- */
function Dashboard({ user, onLogout }) {
  const isFarmer = user.role === "F";
  const tabs = isFarmer
    ? [["prices", "Prices"], ["sell", "Sell"], ["harvests", "My harvests"], ["sales", "Sales"]]
    : [["prices", "Prices"], ["browse", "Browse"], ["offers", "My offers"], ["sales", "Sales"]];
  const [tab, setTab] = useState("prices");
  const [nonce, setNonce] = useState(0); // clicking a tab (even the open one) reloads its data
  return (
    <div className="site">
      <header className="nav">
        <div className="wrap nav-in">
          <Logo />
          <div className="who">
            <span>{user.business || user.firstName} <small>({isFarmer ? "Farmer" : "Buyer"})</small></span>
            <button className="btn quiet small" onClick={onLogout}>Log out</button>
          </div>
        </div>
        <nav className="wrap tabs" aria-label="App">
          {tabs.map(([k, label]) => (
            <button key={k} className={tab === k ? "on" : ""} aria-current={tab === k ? "page" : undefined} onClick={() => { setTab(k); setNonce((n) => n + 1); }}>{label}</button>
          ))}
        </nav>
      </header>
      <main className="wrap app-main" key={`${tab}-${nonce}`}>
        {tab === "prices" && <PricesPanel />}
        {tab === "sell" && <SellPanel onDone={() => setTab("harvests")} />}
        {tab === "harvests" && <HarvestsPanel />}
        {tab === "browse" && <BrowsePanel />}
        {tab === "offers" && <MyOffersPanel />}
        {tab === "sales" && <SalesPanel />}
      </main>
    </div>
  );
}

/* ---------- login / register ---------- */
function AuthPage({ mode, setMode, onUser }) {
  const reg = mode === "register";
  const [f, setF] = useState({ role: "F", firstName: "", lastName: "", phone: "", password: "", language: "Filipino", province: "", town: "", barangay: "", business: "" });
  const [err, setErr] = useState({ fields: {}, msg: "" });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr({ fields: {}, msg: "" });
    try {
      const body = reg ? { ...f, business: f.role === "B" ? f.business : undefined } : { phone: f.phone, password: f.password };
      const r = await api.post(reg ? "/auth/register" : "/auth/login", body);
      onUser(r.user);
    } catch (x) { setErr({ fields: x.fields, msg: x.message }); } finally { setBusy(false); }
  };
  const E = err.fields;
  return (
    <div className="site">
      <header className="nav"><div className="wrap nav-in"><button className="linklike" onClick={() => setMode("home")}><Logo /></button></div></header>
      <main className="wrap auth">
        <h1>{reg ? "Create your free account" : "Welcome back"}</h1>
        <p className="muted">{reg ? "Free for farmers. It takes about a minute." : "Log in with your mobile number."}</p>
        <form className="card form" onSubmit={submit} noValidate>
          <Alert>{Object.keys(E).length ? "Please fix the fields marked below." : err.msg}</Alert>
          {reg && (
            <fieldset className="roles">
              <legend>I am a</legend>
              {[["F", "Farmer"], ["B", "Buyer"]].map(([v, l]) => (
                <label key={v} className={"role" + (f.role === v ? " on" : "")}>
                  <input type="radio" name="role" value={v} checked={f.role === v} onChange={set("role")} /> {l}
                </label>
              ))}
              {E.role && <span className="err">{E.role}</span>}
            </fieldset>
          )}
          {reg && (
            <div className="grid2">
              <Field label="First name" id="firstName" error={E.firstName}><input id="firstName" autoComplete="given-name" maxLength={30} value={f.firstName} onChange={set("firstName")} /></Field>
              <Field label="Last name" id="lastName" error={E.lastName}><input id="lastName" autoComplete="family-name" maxLength={30} value={f.lastName} onChange={set("lastName")} /></Field>
            </div>
          )}
          <Field label="Mobile number" id="phone" error={E.phone} hint="Example: 09171234567">
            <input id="phone" type="tel" inputMode="numeric" autoComplete="tel" maxLength={11} value={f.phone} onChange={set("phone")} />
          </Field>
          <Field label="Password" id="password" error={E.password} hint={reg ? "At least 10 characters, with letters and numbers." : undefined}>
            <input id="password" type="password" autoComplete={reg ? "new-password" : "current-password"} maxLength={128} value={f.password} onChange={set("password")} />
          </Field>
          {reg && f.role === "B" && (
            <Field label="Business name" id="business" error={E.business}><input id="business" maxLength={50} value={f.business} onChange={set("business")} /></Field>
          )}
          {reg && (
            <>
              <div className="grid2">
                <Field label="Province" id="province" error={E.province}><input id="province" maxLength={40} value={f.province} onChange={set("province")} /></Field>
                <Field label="Town or city" id="town" error={E.town}><input id="town" maxLength={40} value={f.town} onChange={set("town")} /></Field>
              </div>
              <div className="grid2">
                <Field label="Barangay" id="barangay" error={E.barangay}><input id="barangay" maxLength={40} value={f.barangay} onChange={set("barangay")} /></Field>
                <Field label="Language" id="language" error={E.language}>
                  <select id="language" value={f.language} onChange={set("language")}>{LANGS.map((l) => (<option key={l}>{l}</option>))}</select>
                </Field>
              </div>
            </>
          )}
          <button className="btn primary block" disabled={busy}>{busy ? "Please wait…" : reg ? "Create account" : "Log in"}</button>
        </form>
        <p className="switch">
          {reg ? "Already have an account?" : "New to FarmPrice?"}{" "}
          <button className="linklike green" onClick={() => setMode(reg ? "login" : "register")}>{reg ? "Log in" : "Create a free account"}</button>
        </p>
      </main>
    </div>
  );
}

/* ---------- public landing page ---------- */
const STEPS = [
  ["Check the price", "See today’s price of your crop before you talk to anyone."],
  ["Post your harvest", "Add the crop, the kilos, and when it will be ready."],
  ["Get offers", "Buyers send their prices. You see them in one list."],
  ["Choose a buyer", "Pick the best offer, or say no. You are never forced."],
  ["Get paid", "Cash on delivery or e-wallet. You always see the status."],
];
const FAQ = [
  ["Is FarmPrice really free for farmers?", "Yes. Farmers never pay. Buyers pay a small fee only when a sale is completed."],
  ["Who can see my phone number?", "Only the person you make a sale with. Other buyers see your first name and your town, never your number."],
  ["How do I know a buyer is real?", "Buyers can be checked by the FarmPrice team and get a Verified badge. After each sale you can rate the buyer."],
  ["How do I get paid?", "Choose cash on delivery or e-wallet. Every sale shows Waiting or Paid, so you always know."],
];

function Landing({ setMode }) {
  const st = useLoad(() => api.get("/prices"));
  const prices = (st.data?.prices ?? []).slice(0, 5);
  return (
    <div className="site">
      <header className="nav">
        <div className="wrap nav-in">
          <Logo />
          <div className="who">
            <button className="btn quiet small" onClick={() => setMode("login")}>Log in</button>
            <button className="btn primary small" onClick={() => setMode("register")}>Create account</button>
          </div>
        </div>
      </header>
      <main>
        <section className="hero wrap">
          <div>
            <p className="eyebrow">For small crop farmers</p>
            <h1>Know today’s price before you sell.</h1>
            <p className="lead">FarmPrice helps farmers check crop prices, find buyers, and get paid fast. It is free for farmers.</p>
            <div className="cta-row">
              <button className="btn primary" onClick={() => setMode("register")}>Create a free account</button>
              <button className="btn ghost" onClick={() => setMode("login")}>Log in</button>
            </div>
          </div>
          <div className="card hero-card">
            <h3>Today’s prices</h3>
            <Loading state={st} empty={!st.loading && !st.error && prices.length === 0 ? "No prices yet." : null}>
              <PriceList prices={prices} />
            </Loading>
          </div>
        </section>
        <section className="band">
          <div className="wrap problem">
            <h2>Farmers work hard. The price should be fair.</h2>
            <div className="problem-grid">
              <p className="story">Picture a farmer carrying 40 kilos of tomatoes to the trader. He does not know today’s price, so he takes what he is offered. His family earns less, and whatever he cannot sell is wasted.</p>
              <p className="fact"><strong>27.0%</strong><span>of Filipino farmers live in poverty.</span><small>PSA, 2023 data</small></p>
            </div>
          </div>
        </section>
        <section className="wrap section">
          <h2>How it works</h2>
          <ol className="steps">
            {STEPS.map(([t, d], i) => (<li key={t}><span className="num">{i + 1}</span><h3>{t}</h3><p>{d}</p></li>))}
          </ol>
        </section>
        <section className="wrap section faq">
          <h2>Questions</h2>
          {FAQ.map(([q, a]) => (<details key={q}><summary>{q}</summary><p>{a}</p></details>))}
        </section>
        <section className="closing">
          <div className="wrap">
            <h2>Know the price. Find the buyer. Keep more of your harvest.</h2>
            <button className="btn light" onClick={() => setMode("register")}>Create a free account</button>
          </div>
        </section>
      </main>
      <footer className="wrap foot"><Logo /><p>Prices marked “Sample” are for testing only.</p></footer>
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState(undefined); // undefined = still checking, null = logged out
  const [mode, setMode] = useState("home");

  useEffect(() => {
    setUnauthorizedHandler(() => { setUser(null); setMode("login"); });
    api.get("/auth/me").then((r) => setUser(r.user)).catch(() => setUser(null));
  }, []);

  const logout = async () => { try { await api.post("/auth/logout"); } finally { setUser(null); setMode("home"); } };

  if (user === undefined) return <p className="boot">Loading…</p>;
  if (user) return <Dashboard user={user} onLogout={logout} />;
  if (mode === "login" || mode === "register") return <AuthPage mode={mode} setMode={setMode} onUser={setUser} />;
  return <Landing setMode={setMode} />;
}
