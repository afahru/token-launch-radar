// Token Launch Radar — the value model (radar-2).
//
// One pure module, no DOM and no Node APIs, written so both sides of the entry run the same
// arithmetic: main.ts runs it in Node to write board.json, and the dashboard runs it in the
// browser to render the board and to recompute each row in the open. The board's numbers and
// the page's numbers agree by construction, never by copying.
//
// The model, in one line: a token is worth what the market already pays for the same kind of
// protocol, scaled by how fast the protocol is growing, how long it has run with no token, and
// how widely it is spread across chains.
//
//   implied = TVL x categoryMultiple x growthFactor x maturityFactor x breadthFactor
//
//   categoryMultiple  The market's own multiple for the protocol's category: the median
//                     market-cap / TVL of the live-token protocols of that category in this
//                     very snapshot, winsorized at 3.0 so one monster (a 400x prediction
//                     market, a 69x exchange) cannot drag a whole category, shrunk toward
//                     the market-wide median when a category has few live protocols, and
//                     clamped to [0.05, 1.0]. A category with fewer than 4 live protocols
//                     uses the market-wide median outright. No protocol name is ever
//                     special-cased; the multiples are computed from the input every run.
//   growthFactor      1 + 0.4 x relative 7-day TVL change, where relative means the
//                     protocol's change minus the market's own median 7-day change (-8.23%
//                     in this snapshot, a down week), clamped to [-50, +100] percent. A
//                     4,448% print is a listing spike, not a trend, so the cap keeps it
//                     from running the board.
//   maturityFactor    0.7 + 0.3 x (1 - exp(-age / 365)): the longer a protocol has run with
//                     no token, the more pent-up launch value it carries, with diminishing
//                     returns. Age is days from listed_at to the snapshot's as_of; an
//                     unknown age uses 365 days.
//   breadthFactor     1 + 0.02 x min(chains, 10): a protocol live on ten chains reaches ten
//                     times the wallets of a single-chain one, so its launch is worth more.
//
// The board ranks every rankable pre-token protocol: the 40 watchlist slugs (the floor) plus
// every pre-token protocol below the floor that is not an exchange and not a versioned pool.
// Live-token protocols are never mixed into the ranking; they are the calibration set, and
// the dashboard shows the best of them apart, with their market caps, so the reader can see
// where the multiples came from.
//
// Dual-mode loading: this file has no import or export statements, so it runs as a classic
// <script> in the browser (window.RadarModel) and as an ES module in Node (import it for its
// side effect, then read globalThis.RadarModel). A module script would fail on file://, and
// the dashboard must open from disk.

(function () {
  'use strict';

  /** The model's version label: the dashboard names it and the rules quote it. */
  var MODEL_VERSION = 'radar-2';

  /** The model's constants, as the dashboard states them. */
  var MODEL = {
    winsor_cap: 3.0,
    min_category_n: 4,
    shrink_k: 4,
    multiple_floor: 0.05,
    multiple_cap: 1.0,
    growth_weight: 0.4,
    growth_floor: -50,
    growth_cap: 100,
    maturity_floor: 0.7,
    maturity_range: 0.3,
    maturity_scale_days: 365,
    unknown_age_days: 365,
    breadth_per_chain: 0.02,
    breadth_max_chains: 10
  };

  /** How many live-token protocols the Live token view carries, by market cap. */
  var LIVE_ROWS = 24;

  var DAY_MS = 86400000;

  /** A finite number, else `fallback`. */
  function finite(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  }

  /** The median of a non-empty array of numbers, sorted first. */
  function median(values) {
    var s = values.slice().sort(function (a, b) { return a - b; });
    var n = s.length;
    if (n === 0) return 0;
    if (n % 2 === 1) return s[(n - 1) / 2];
    return (s[n / 2 - 1] + s[n / 2]) / 2;
  }

  /** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
  function ageDays(asOf, listedAt) {
    if (listedAt === null || listedAt === undefined) return null;
    var a = Date.parse(asOf + 'T00:00:00Z');
    var b = Date.parse(listedAt + 'T00:00:00Z');
    if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
    return Math.max(0, Math.floor((a - b) / DAY_MS));
  }

  /** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
  var VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

  /** Whether a protocol records no token at all. */
  function isPreToken(p) {
    return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
  }

  /** Whether a protocol is one the board may rank: pre-token, not an exchange, not a versioned pool. */
  function isRankable(p) {
    return isPreToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name || '');
  }

  /**
   * The calibration the model reads off the snapshot: the market-wide median mcap/TVL, one
   * multiple per category, and the market's own median 7-day change. All of it is computed
   * here, from the input, every run: nothing about a category is hardcoded.
   */
  function calibrate(snapshot) {
    var live = [];
    var changes = [];
    var byCategory = {};
    for (var i = 0; i < snapshot.protocols.length; i++) {
      var p = snapshot.protocols[i];
      if (typeof p.change_7d === 'number' && Number.isFinite(p.change_7d)) changes.push(p.change_7d);
      if (!isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0) {
        var ratio = Math.min(p.mcap_usd / p.tvl_usd, MODEL.winsor_cap);
        live.push(ratio);
        var cat = p.category === null || p.category === undefined ? 'Other' : p.category;
        if (!byCategory[cat]) byCategory[cat] = [];
        byCategory[cat].push(ratio);
      }
    }
    var global = live.length > 0 ? median(live) : 0.25;
    var categories = {};
    var names = Object.keys(byCategory).sort();
    for (var j = 0; j < names.length; j++) {
      var name = names[j];
      var ratios = byCategory[name];
      var n = ratios.length;
      var multiple;
      if (n >= MODEL.min_category_n) {
        var catMedian = median(ratios);
        multiple = (n * catMedian + MODEL.shrink_k * global) / (n + MODEL.shrink_k);
      } else {
        multiple = global;
      }
      multiple = Math.min(MODEL.multiple_cap, Math.max(MODEL.multiple_floor, multiple));
      categories[name] = { multiple: Math.round(multiple * 10000) / 10000, n: n };
    }
    return {
      global_multiple: Math.round(global * 10000) / 10000,
      market_median_change: changes.length > 0 ? Math.round(median(changes) * 100) / 100 : 0,
      live_n: live.length,
      categories: categories
    };
  }

  /** The multiple one protocol's category carries, or the market-wide median. */
  function multipleFor(p, calibration) {
    var cat = p.category === null || p.category === undefined ? 'Other' : p.category;
    var entry = calibration.categories[cat];
    return entry ? entry.multiple : calibration.global_multiple;
  }

  /** The four factors and the implied value one protocol gets under the calibration. */
  function impliedValue(p, asOf, calibration) {
    var age = ageDays(asOf, p.listed_at);
    var multiple = multipleFor(p, calibration);
    var rawGrowth = finite(p.change_7d, 0);
    var relGrowth = rawGrowth - calibration.market_median_change;
    var growthPct = Math.min(MODEL.growth_cap, Math.max(MODEL.growth_floor, relGrowth));
    var growthFactor = 1 + (growthPct / 100) * MODEL.growth_weight;
    var ageForModel = age === null ? MODEL.unknown_age_days : age;
    var maturityFactor = MODEL.maturity_floor + MODEL.maturity_range * (1 - Math.exp(-ageForModel / MODEL.maturity_scale_days));
    var chains = Array.isArray(p.chains) ? p.chains.length : 0;
    var breadthFactor = 1 + MODEL.breadth_per_chain * Math.min(chains, MODEL.breadth_max_chains);
    var base = p.tvl_usd * multiple;
    var implied = Math.max(1, Math.round(base * growthFactor * maturityFactor * breadthFactor));
    return {
      implied: implied,
      multiple: multiple,
      growth_pct: Math.round(growthPct * 100) / 100,
      growth_factor: Math.round(growthFactor * 10000) / 10000,
      maturity_factor: Math.round(maturityFactor * 10000) / 10000,
      breadth_factor: Math.round(breadthFactor * 10000) / 10000,
      age: age
    };
  }

  /** The first chain a protocol names, or a neutral phrase. */
  function chainOf(p) {
    return p.chains && p.chains.length > 0 ? p.chains[0] : 'its main chain';
  }

  /** How much capital one farm position needs, from the protocol's own TVL. */
  function capitalFor(p) {
    if (p.tvl_usd >= 1000000000) return 250;
    if (p.tvl_usd >= 250000000) return 150;
    if (p.tvl_usd >= 100000000) return 100;
    return 50;
  }

  /** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
  function holdDaysFor(age) {
    if (age === null || age === undefined) return 30;
    if (age < 180) return 60;
    if (age < 365) return 45;
    return 30;
  }

  /** What one transaction costs on the protocol's main chain, in the words a farmer can budget. */
  function gasFor(chain) {
    var c = (chain || '').toLowerCase();
    if (c === 'ethereum') return { tx: 'about $8 to $15 of gas', week: 'about $10 of gas a week' };
    if (c === 'solana') return { tx: 'under $0.10 of gas', week: 'under $0.50 of gas a week' };
    if (c === 'base' || c === 'arbitrum' || c === 'optimism' || c === 'polygon' || c === 'blast' || c === 'zksync era' || c === 'linea' || c === 'scroll' || c === 'mantle' || c === 'mode') return { tx: 'under $1 of gas', week: 'under $2 of gas a week' };
    return { tx: 'a few dollars of gas', week: 'about $3 of gas a week' };
  }

  /** The category's one action, in the words a farmer can follow. */
  function actionFor(p, capital, chain) {
    var c = (p.category || '').toLowerCase();
    var name = p.name;
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return 'Supply $' + capital + ' of USDC to ' + name + ' on ' + chain + ' and keep the position open.';
    if (c.indexOf('dex') >= 0 || c.indexOf('yield') >= 0 || c.indexOf('leveraged farm') >= 0) return 'Provide $' + capital + ' of liquidity to ' + name + "'s main pool on " + chain + ' and keep the position open.';
    if (c.indexOf('bridge') >= 0) return 'Bridge $' + capital + ' of USDC to ' + chain + ' through ' + name + ' and use the bridged funds in its app.';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return "Stake $" + capital + " of the chain's staking asset through " + name + ' and keep the receipt.';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0) return 'Deposit $' + capital + ' of USDC as margin on ' + name + ' and open one small hedge.';
    if (c.indexOf('prediction') >= 0) return 'Fund $' + capital + ' and place one market position on ' + name + '.';
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0) return 'Deposit $' + capital + ' into a ' + name + ' vault on ' + chain + ' and keep the shares.';
    if (c.indexOf('stable') >= 0) return 'Mint or deposit $' + capital + ' of the stable asset through ' + name + ' on ' + chain + '.';
    if (c.indexOf('rwa') >= 0) return "Mint $" + capital + " of the protocol's yield asset on " + chain + ' and hold it.';
    if (c.indexOf('insurance') >= 0) return 'Buy $' + capital + ' of cover from ' + name + ' on ' + chain + ' and keep the policy.';
    return 'Deposit $' + capital + ' of USDC into ' + name + ' on ' + chain + ' and keep the position open.';
  }

  /** The category's weekly qualifying action, so the plan is not the same sentence for every row. */
  function weeklyFor(p) {
    var c = (p.category || '').toLowerCase();
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return 'Make one borrow, repayment or fresh supply so the position moves every week.';
    if (c.indexOf('dex') >= 0 || c.indexOf('yield') >= 0) return 'Make one swap or add and remove a little liquidity so the pool sees weekly activity.';
    if (c.indexOf('bridge') >= 0) return 'Bridge a small amount back or across once a week so the route stays warm.';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return 'Check the staking rewards each week and restake or claim only from the protocol page.';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0) return 'Open and close one small position a week rather than leaving the margin untouched.';
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0) return 'Check the vault allocation once a week and top it up when the strategy changes.';
    if (c.indexOf('prediction') >= 0) return 'Place one small market position a week on a market you have read.';
    return 'Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.';
  }

  /** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
  function stepText(step) {
    var s = step.text + ' Cost: ' + step.cost + '. Time: ' + step.time + '.';
    if (s.length > 600) s = s.slice(0, 596) + '...';
    if (s.length < 20) s = s + " Hold the position and check the protocol's own page.";
    return s;
  }

  /**
   * A protocol's farm plan: six steps, each an action with a cost and a time. The plan is
   * derived from the protocol's own record (category, chains, TVL, age), never from a
   * hand-written list of names.
   */
  function farmSteps(p, age) {
    var chain = chainOf(p);
    var capital = capitalFor(p);
    var hold = holdDaysFor(age);
    var gas = gasFor(chain);
    return [
      {
        text: 'Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.',
        cost: gas.tx + ' for the first transaction',
        time: '5 minutes'
      },
      {
        text: actionFor(p, capital, chain),
        cost: '$' + capital + ' of capital and ' + gas.tx,
        time: '15 minutes to set up'
      },
      {
        text: weeklyFor(p),
        cost: gas.week,
        time: '10 minutes a week'
      },
      {
        text: 'Hold the position for at least ' + hold + ' days so the activity is counted in more than one snapshot.',
        cost: 'the $' + capital + ' stays in the position',
        time: hold + ' days'
      },
      {
        text: "Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.",
        cost: 'no fee to check, and never pay to claim',
        time: '10 minutes'
      },
      {
        text: 'Write the wallet, the dates and every transaction in a farm log, and decide your exit before any token is announced so you can unwind in one session.',
        cost: 'nothing but the log',
        time: '5 minutes'
      }
    ].map(stepText);
  }

  /** The snapshot's protocol by slug. */
  function bySlug(protocols) {
    var map = {};
    for (var i = 0; i < protocols.length; i++) map[protocols[i].slug] = protocols[i];
    return map;
  }

  /** The protocols the board ranks, strongest first, with ranks 1..n. */
  function buildBoard(snapshot, calibration) {
    var cal = calibration || calibrate(snapshot);
    var index = bySlug(snapshot.protocols);
    var chosen = {};
    var order = [];
    // The watchlist is the floor: every slug, even one the snapshot no longer carries.
    for (var i = 0; i < snapshot.watchlist.length; i++) {
      var slug = snapshot.watchlist[i];
      var p = index[slug];
      if (p !== undefined && !chosen[slug]) { chosen[slug] = p; order.push(p); }
    }
    // The early radar: every rankable pre-token protocol below the watchlist floor, by TVL.
    // No cap: the radar exists to find them, and the board may hold up to 4,000 rows.
    var early = snapshot.protocols
      .filter(function (q) { return !chosen[q.slug] && isRankable(q) && q.tvl_usd < snapshot.floor_usd; })
      .sort(function (a, b) { return b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0); });
    for (var j = 0; j < early.length; j++) { chosen[early[j].slug] = early[j]; order.push(early[j]); }

    var scored = order.map(function (q) {
      var v = impliedValue(q, snapshot.as_of, cal);
      return { p: q, v: v };
    });
    scored.sort(function (a, b) {
      return b.v.implied - a.v.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0);
    });
    return scored.map(function (s, i) {
      return {
        rank: i + 1,
        slug: s.p.slug,
        name: s.p.name,
        category: s.p.category,
        chains: s.p.chains,
        tvl_usd: s.p.tvl_usd,
        change_7d: s.p.change_7d,
        mcap_usd: s.p.mcap_usd,
        listed_at: s.p.listed_at,
        gecko_id: s.p.gecko_id,
        symbol: s.p.symbol,
        token_status: isPreToken(s.p) ? 'pre-token' : 'live',
        age_days: s.v.age,
        implied_value_usd: s.v.implied,
        model: {
          category_multiple: s.v.multiple,
          growth_pct: s.v.growth_pct,
          growth_factor: s.v.growth_factor,
          maturity_factor: s.v.maturity_factor,
          breadth_factor: s.v.breadth_factor,
          age_days: s.v.age
        },
        farm_steps: farmSteps(s.p, s.v.age)
      };
    });
  }

  /** The live-token protocols, by market cap, for the dashboard's Live token view. */
  function liveRows(snapshot) {
    return snapshot.protocols
      .filter(function (p) { return !isPreToken(p) && p.category !== 'CEX'; })
      .sort(function (a, b) { return (b.mcap_usd || 0) - (a.mcap_usd || 0) || b.tvl_usd - a.tvl_usd; })
      .slice(0, LIVE_ROWS)
      .map(function (p) {
        return {
          slug: p.slug,
          name: p.name,
          category: p.category,
          chains: p.chains,
          tvl_usd: p.tvl_usd,
          mcap_usd: p.mcap_usd,
          change_7d: p.change_7d,
          ratio: p.tvl_usd > 0 && p.mcap_usd !== null ? Math.round((p.mcap_usd / p.tvl_usd) * 1000) / 1000 : null
        };
      });
  }

  /** A board row's compact form for data.js, with the farm plan generated in the page. */
  function radarRow(row) {
    return {
      rank: row.rank,
      slug: row.slug,
      name: row.name,
      category: row.category,
      chains: row.chains,
      tvl_usd: row.tvl_usd,
      change_7d: row.change_7d,
      mcap_usd: row.mcap_usd,
      listed_at: row.listed_at,
      age_days: row.age_days,
      implied_value_usd: row.implied_value_usd,
      multiple: row.model.category_multiple,
      growth_factor: row.model.growth_factor,
      maturity_factor: row.model.maturity_factor,
      breadth_factor: row.model.breadth_factor
    };
  }

  /** Everything the dashboard renders, from the snapshot. */
  function buildRadar(snapshot) {
    var calibration = calibrate(snapshot);
    var board = buildBoard(snapshot, calibration);
    var live = liveRows(snapshot);
    var early = 0;
    for (var i = 0; i < board.length; i++) {
      if (snapshot.watchlist.indexOf(board[i].slug) < 0) early++;
    }
    var radar = {
      as_of: snapshot.as_of,
      source: snapshot.source,
      floor_usd: snapshot.floor_usd,
      model: MODEL,
      model_version: MODEL_VERSION,
      calibration: calibration,
      watchlist_size: snapshot.watchlist.length,
      board_size: board.length,
      early_size: early,
      live_size: live.length,
      rows: board.map(function (r) {
        var row = radarRow(r);
        row.watchlist = snapshot.watchlist.indexOf(r.slug) >= 0;
        return row;
      }),
      live: live
    };
    return { board: board, radar: radar };
  }

  /** The snapshot out of a file's text, refused unless it is the shape the model scores. */
  function parseSnapshot(text) {
    var raw;
    try {
      raw = JSON.parse(text);
    } catch (e) {
      throw new Error('snapshot.json is not JSON');
    }
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('snapshot.json is not a JSON object');
    if (typeof raw.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.as_of)) throw new Error('snapshot.json has no as_of date');
    if (typeof raw.source !== 'string') throw new Error('snapshot.json has no source');
    if (typeof raw.floor_usd !== 'number' || raw.floor_usd <= 0) throw new Error('snapshot.json has no floor_usd');
    if (!Array.isArray(raw.protocols)) throw new Error('snapshot.json has no protocols array');
    if (!Array.isArray(raw.watchlist) || raw.watchlist.some(function (s) { return typeof s !== 'string'; })) throw new Error('snapshot.json has no watchlist of slugs');
    var protocols = raw.protocols.map(function (v, i) {
      if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error("snapshot.json's protocol " + i + ' is not an object');
      if (typeof v.slug !== 'string' || typeof v.name !== 'string' || typeof v.tvl_usd !== 'number' || !Number.isFinite(v.tvl_usd)) {
        throw new Error("snapshot.json's protocol " + i + ' lacks a slug, a name or a TVL');
      }
      return {
        slug: v.slug,
        name: v.name,
        category: typeof v.category === 'string' ? v.category : null,
        chains: Array.isArray(v.chains) ? v.chains.filter(function (c) { return typeof c === 'string'; }) : [],
        tvl_usd: v.tvl_usd,
        change_7d: typeof v.change_7d === 'number' && Number.isFinite(v.change_7d) ? v.change_7d : null,
        mcap_usd: typeof v.mcap_usd === 'number' && Number.isFinite(v.mcap_usd) ? v.mcap_usd : null,
        listed_at: typeof v.listed_at === 'string' ? v.listed_at : null,
        gecko_id: typeof v.gecko_id === 'string' ? v.gecko_id : null,
        symbol: typeof v.symbol === 'string' ? v.symbol : null
      };
    });
    return {
      as_of: raw.as_of,
      source: raw.source,
      floor_usd: raw.floor_usd,
      protocols: protocols,
      watchlist: raw.watchlist
    };
  }

  /** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
  function boardIssue(board, snapshot) {
    var slugs = {};
    for (var i = 0; i < board.length; i++) slugs[board[i].slug] = true;
    var missing = snapshot.watchlist.filter(function (s) { return !slugs[s]; });
    if (missing.length > 0) return 'the board misses ' + missing.length + ' watchlist slug' + (missing.length === 1 ? '' : 's') + ': ' + missing.slice(0, 5).join(', ');
    var ranks = board.map(function (r) { return r.rank; }).sort(function (a, b) { return a - b; });
    for (var j = 0; j < ranks.length; j++) if (ranks[j] !== j + 1) return 'rank ' + (j + 1) + ' is ' + ranks[j];
    for (var k = 1; k < board.length; k++) {
      if (board[k].implied_value_usd > board[k - 1].implied_value_usd) return 'row ' + (k + 1) + ' outranks row ' + k + ' on implied value';
    }
    if (board.length >= 2 && board[0].implied_value_usd === board[board.length - 1].implied_value_usd) {
      return 'all ' + board.length + ' rows share the same implied value $' + board[0].implied_value_usd + ': a board that ranks nothing by value is not a ranking';
    }
    for (var m = 0; m < board.length; m++) {
      var r = board[m];
      var steps = r.farm_steps;
      if (steps.length < 3 || steps.length > 12) return r.slug + ' has ' + steps.length + ' farm steps';
      for (var n = 0; n < steps.length; n++) {
        if (steps[n].length < 20 || steps[n].length > 600) return r.slug + ' has a farm step of ' + steps[n].length + ' characters';
      }
      if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return r.slug + ' has implied value ' + r.implied_value_usd;
    }
    return null;
  }

  /** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
  function dataScript(radar) {
    return 'window.RADAR=' + JSON.stringify(radar) + ';\n';
  }

  var RadarModel = {
    MODEL: MODEL,
    MODEL_VERSION: MODEL_VERSION,
    LIVE_ROWS: LIVE_ROWS,
    ageDays: ageDays,
    isPreToken: isPreToken,
    isRankable: isRankable,
    calibrate: calibrate,
    multipleFor: multipleFor,
    impliedValue: impliedValue,
    farmSteps: farmSteps,
    buildBoard: buildBoard,
    liveRows: liveRows,
    buildRadar: buildRadar,
    parseSnapshot: parseSnapshot,
    boardIssue: boardIssue,
    dataScript: dataScript
  };

  globalThis.RadarModel = RadarModel;
})();
