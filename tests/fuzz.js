"use strict"

/**
 * Wellington fuzz 压测：随机驱动完整对局直到 game_over，验证无崩溃/无卡死
 * 用法：node tests/fuzz.js [局数] [seed]
 */

const r = require("../rules.js")

const GAMES = Number(process.argv[2] || 20)
const SEED0 = Number(process.argv[3] || 20260814)

let crashes = 0
let timeouts = 0
let finished = 0

function runGame(seed) {
	const game = r.setup(seed, "1812 Start", {})
	let g = game
	let steps = 0
	const MAX_STEPS = 3000
	let last_state = null
	let same_streak = 0

	while (g.state !== "game_over" && steps < MAX_STEPS) {
		steps++
		// 防卡死：同一状态连续无进展 30 次 → 放弃
		if (g.state === last_state) {
			same_streak++
			if (same_streak > 30) {
				timeouts++
				return { result: "stuck", state: g.state, steps }
			}
		} else {
			same_streak = 0
			last_state = g.state
		}


		// 事件选择/拦截/规避自动推进（actor 在下方定义，这里用局部 actor3）
		const actor3 = g.active && g.active !== "None" ? g.active : (steps % 2 === 0 ? "French" : "Allied")
		if (g.state === 'event_choice') {
			const v2 = r.view(g, actor3)
			const target = v2.where ? v2.where[0] : v2.pieces_options ? v2.pieces_options[0] : null
			if (target !== null && v2.where) { g = r.action(JSON.parse(JSON.stringify(g)), actor3, 'space', target); continue; }
			if (target !== null && v2.pieces_options) { g = r.action(JSON.parse(JSON.stringify(g)), actor3, 'piece', target); continue; }
			const act = v2.actions || {}
			const pick = Object.keys(act).find(k => k === 'pick_card' || k === 'pick_option')
			if (pick) { g = r.action(JSON.parse(JSON.stringify(g)), actor3, pick, Array.isArray(act[pick]) ? act[pick][0] : undefined); continue; }
			timeouts++; return { result: 'event_choice_stuck', state: g.state, steps }
		}
		if (g.state === 'intercept_choice') {
			const v2 = r.view(g, actor3)
			const act = v2.actions || {}
			const ic = Object.keys(act).find(k => k === 'intercept')
			if (ic && Math.random() < 0.5) { g = r.action(JSON.parse(JSON.stringify(g)), actor3, ic, Array.isArray(act[ic]) ? act[ic][0] : undefined); continue; }
			g = r.action(JSON.parse(JSON.stringify(g)), actor3, 'pass_intercept'); continue;
		}
		if (g.state === 'evade_choice') {
			g = r.action(JSON.parse(JSON.stringify(g)), actor3, Math.random() < 0.5 ? 'evade' : 'stand_fight'); continue;
		}
		if (g.state === 'move_response') {
			// 偶尔打移动响应卡，否则跳过
			const v2 = r.view(g, actor3)
			const act = v2.actions || {}
			const mc = Object.keys(act).find(k => k === 'play_move_response')
			if (mc && Math.random() < 0.3) { g = r.action(JSON.parse(JSON.stringify(g)), actor3, mc, Array.isArray(act[mc]) ? act[mc][0] : undefined); continue; }
			g = r.action(JSON.parse(JSON.stringify(g)), actor3, 'pass_move_response'); continue;
		}
		if (g.state === 'cb_choice') {
			g = r.action(JSON.parse(JSON.stringify(g)), actor3, Math.random() < 0.5 ? 'cb_dice' : 'cb_discard'); continue;
		}
		if (g.state === 'cb_discard') {
			const v2 = r.view(g, actor3)
			const act = v2.actions || {}
			const pc = Object.keys(act).find(k => k === 'cb_pick')
			if (pc) { g = r.action(JSON.parse(JSON.stringify(g)), actor3, pc, Array.isArray(act[pc]) ? act[pc][0] : undefined); continue; }
			g = r.action(JSON.parse(JSON.stringify(g)), actor3, 'cb_discard_none'); continue;
		}
		if (g.state === 'hg_choice') {
			g = r.action(JSON.parse(JSON.stringify(g)), actor3, Math.random() < 0.5 ? 'hg_dice' : 'hg_discard'); continue;
		}
		if (g.state === 'hg_discard') {
			const v2 = r.view(g, actor3)
			const act = v2.actions || {}
			const pc = Object.keys(act).find(k => k === 'hg_pick')
			if (pc) { g = r.action(JSON.parse(JSON.stringify(g)), actor3, pc, Array.isArray(act[pc]) ? act[pc][0] : undefined); continue; }
			g = r.action(JSON.parse(JSON.stringify(g)), actor3, 'hg_dice'); continue;
		}
		if (g.state === 'another_day_intercept') {
			const v2 = r.view(g, actor3)
			const act = v2.actions || {}
			const pc = Object.keys(act).find(k => k === 'piece')
			if (pc && Math.random() < 0.5) { g = r.action(JSON.parse(JSON.stringify(g)), actor3, 'piece', Array.isArray(act[pc]) ? act[pc][0] : undefined); continue; }
			g = r.action(JSON.parse(JSON.stringify(g)), actor3, 'end_another_day'); continue;
		}
		if (g.state === 'preempt_choice') {
			g = r.action(JSON.parse(JSON.stringify(g)), actor3, Math.random() < 0.5 ? 'preempt' : 'pass_preempt'); continue;
		}
		if (g.state === 'forced_loss') {
			const v2 = r.view(g, actor3)
			if (v2.pieces_options && v2.pieces_options.length) {
				g = r.action(JSON.parse(JSON.stringify(g)), actor3, 'piece', v2.pieces_options[0]); continue;
			}
			g = r.action(JSON.parse(JSON.stringify(g)), actor3, 'confirm_forced_loss'); continue;
		}
		if (g.state === 'deploy_phase') {
			g = r.action(JSON.parse(JSON.stringify(g)), actor3, 'end_deploy'); continue;
		}
		if (g.state === 'sea_pick' || g.state === 'sea_target') {
			const v2 = r.view(g, actor3)
			if (v2.where && v2.where.length) {
				g = r.action(JSON.parse(JSON.stringify(g)), actor3, 'space', v2.where[0]); continue;
			}
			g = r.action(JSON.parse(JSON.stringify(g)), actor3, g.state === 'sea_pick' ? 'end_sea' : 'cancel_sea'); continue;
		}
		if (g.state === 'discard_space') {
			const v2 = r.view(g, actor3)
			if (v2.where && v2.where.length) { g = r.action(JSON.parse(JSON.stringify(g)), actor3, 'space', v2.where[0]); continue; }
			g = r.action(JSON.parse(JSON.stringify(g)), actor3, 'cancel_discard'); continue;
		}
		// 战斗自动推进
		if (g.state === 'battle' || g.state === 'battle_response' || g.state === 'siege_round' || g.state === 'siege_select') {
			const st = g.state;
			const actor2 = g.active && g.active !== 'None' ? g.active : 'French';
			if (st === 'battle') {
				const c = g.combat;
				if (c.done) { g = r.action(JSON.parse(JSON.stringify(g)), actor2, 'resolve'); continue; }
				if (c.card_phase) { g = r.action(JSON.parse(JSON.stringify(g)), actor2, 'skip_battle_cards'); continue; }
				g = r.action(JSON.parse(JSON.stringify(g)), actor2, 'roll'); continue;
			}
			if (st === 'battle_response') { g = r.action(JSON.parse(JSON.stringify(g)), actor2, 'pass_response'); continue; }
			if (st === 'siege_select') { g = r.action(JSON.parse(JSON.stringify(g)), actor2, 'cancel_siege'); continue; }
			if (st === 'siege_round') {
				const c = g.combat;
				if (c.done) { g = r.action(JSON.parse(JSON.stringify(g)), actor2, 'siege_done'); continue; }
				if (c.card_phase) { g = r.action(JSON.parse(JSON.stringify(g)), actor2, 'skip_siege_cards'); continue; }
				g = r.action(JSON.parse(JSON.stringify(g)), actor2, 'siege_roll'); continue;
			}
		}

		// 按 active 角色取动作（active="None" 时轮流）
		const actor = g.active && g.active !== "None" ? g.active : (steps % 2 === 0 ? "French" : "Allied")
		const v = r.view(g, actor)
		const actions = v.actions
		if (!actions || !Object.keys(actions).length) {
			// 无动作：尝试 end_impulse / continue 等兜底（view 用另一角色再看）
			const v2 = r.view(g, actor === "French" ? "Allied" : "French")
			if (v2.actions && Object.keys(v2.actions).length) {
				const names2 = Object.keys(v2.actions).filter((a) => a !== "undo")
				const name2 = names2[Math.floor(Math.random() * names2.length)]
				const arg2 = Array.isArray(v2.actions[name2]) ? v2.actions[name2][0] : undefined
				g = r.action(JSON.parse(JSON.stringify(g)), actor === "French" ? "Allied" : "French", name2, arg2)
				continue
			}
			timeouts++
			return { result: "no_actions", state: g.state, active: g.active, steps }
		}
		// 随机选动作（排除 undo）
		const names = Object.keys(actions).filter((a) => a !== "undo")
		const name = names[Math.floor(Math.random() * names.length)]
		const arg_list = actions[name]
		let arg
		if (Array.isArray(arg_list)) {
			arg = arg_list[Math.floor(Math.random() * arg_list.length)]
		}
		g = r.action(JSON.parse(JSON.stringify(g)), actor, name, arg)
		if (!g) {
			crashes++
			return { result: "crash_null", state: last_state, steps }
		}
		// server 契约：非 game_over 状态 active 绝不能为 None/null（否则 SQL_FINISH_GAME）
		if (g.state !== "game_over" && (!g.active || g.active === "None")) {
			crashes++
			return { result: "nobody_active", state: g.state, steps }
		}
	}

	if (g.state === "game_over") {
		finished++
		return { result: "finished", steps, victory: g.victory }
	}
	timeouts++
	return { result: "timeout", state: g.state, steps }
}

console.log(`fuzz：${GAMES} 局（seed ${SEED0}）`)
const results = []
for (let i = 0; i < GAMES; i++) {
	try {
		results.push(runGame(SEED0 + i))
	} catch (e) {
		crashes++
		results.push({ result: "exception", error: e.message })
		console.log(`  局 ${i + 1}: 异常 ${e.message}`)
		console.log((e.stack || "").split(String.fromCharCode(10)).slice(1, 4).join(" | "))
	}
}
const finished_count = results.filter((x) => x.result === "finished").length
const stuck = results.filter((x) => x.result === "stuck" || x.result === "no_actions")
console.log(`完成：${finished_count}/${GAMES} | 卡死：${stuck.length} | 崩溃：${crashes}`)
if (stuck.length) {
	console.log("卡死样例:", JSON.stringify(stuck[0]))
}
const avg = Math.round(results.filter((x) => x.result === "finished").reduce((a, x) => a + x.steps, 0) / Math.max(1, finished_count))
console.log(`平均步数：${avg}`)
process.exit(crashes > 0 || stuck.length > 3 ? 1 : 0)
