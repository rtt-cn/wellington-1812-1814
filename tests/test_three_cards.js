// 三张卡定向测试：Cavalry Brigade / Sieze the High Ground / Another Day of Battle
const r = require("../rules.js")
const d = require("../data.js")
let failed = 0
function assert(cond, msg) {
	if (!cond) { failed++; console.log("  ✗ FAIL:", msg) } else { console.log("  ✓", msg) }
}

function make_cp(seed) {
	let g = r.setup(seed, "1812 Start", {})
	g = r.action(g, "French", "start_game")
	g = r.action(g, "French", "begin_impulse")
	g = r.action(g, "Allied", "end_impulse")
	let pick = null
	for (const n of g.factions.FS.hand) { if (!d.cards[n].flags.j) { pick = n; break } }
	if (pick === null) pick = g.factions.FS.hand[0]
	g = r.action(g, "French", "play_card", pick)
	if (g.state === "choose_usage") g = r.action(g, "French", "cp")
	return g
}

function force_battle(g) {
	const cr = d.space_name["Ciudad Rodrigo"]
	const br_unit = g.pieces.find((p) => p.kind === "unit" && p.faction === "BR" && p.space === 0)
	if (br_unit) br_unit.space = cr
	const fs_unit = g.pieces.find((p) => p.kind === "unit" && p.faction === "FS" && p.space === 0)
	const neighbor = d.spaces[cr].connections[0].to
	fs_unit.space = neighbor
	g = r.action(g, "French", "move")
	g = r.action(g, "French", "piece", fs_unit.id)
	g = r.action(g, "French", "space", cr)
	let guard = 0
	while (guard < 10) {
		guard++
		if (g.state === "move_response") { g = r.action(g, g.active, "pass_move_response"); continue }
		if (g.state === "intercept_choice") { g = r.action(g, g.active, "pass_intercept"); continue }
		break
	}
	return g
}

// 跳过战斗卡阶段 → 进入响应阶段（cards 时机）
function skip_to_response(g) {
	let guard = 0
	while (g.state === "battle" && guard < 10) {
		guard++
		const c = g.combat
		if (c.done) break
		if (c.card_phase) {
			const actor = c.card_phase === c.att_faction ? "French" : "Allied"
			g = r.action(g, actor, "skip_battle_cards")
		} else break
	}
	return g
}

// ---------- 1. The Cavalry Brigade ----------
console.log("== The Cavalry Brigade ==")
{
	// +2 骰选项
	let g = make_cp(201)
	g = force_battle(g)
	assert(g.state === "battle", `进入战斗（${g.state}）`)
	g.factions.FS.hand.push(d.card_name["The Cavalry Brigade"])
	g = skip_to_response(g)
	assert(g.state === "battle_response", `进入响应阶段（${g.state}）`)
	const v = r.view(g, "French")
	const acts = v.actions || {}
	const rc = Array.isArray(acts.response_card) ? acts.response_card : []
	assert(rc.includes(d.card_name["The Cavalry Brigade"]), "响应阶段可打骑兵旅")
	g = r.action(g, "French", "response_card", d.card_name["The Cavalry Brigade"])
	assert(g.state === "cb_choice", "骑兵旅 → cb_choice")
	g = r.action(g, "French", "cb_dice")
	assert(g.state === "battle_response", "+2 骰后回响应阶段")
	assert(g.combat.battle_cards.att.includes(d.card_name["The Cavalry Brigade"]), "骑兵旅注册进战斗卡")
	assert(g.combat.battle_card_round.att["The Cavalry Brigade"] === 1, "记录本轮")
	g = r.action(g, "French", "pass_response")
	g = r.action(g, "Allied", "pass_response")

	// 弃敌卡选项
	let g2 = make_cp(202)
	g2 = force_battle(g2)
	g2.factions.FS.hand.push(d.card_name["The Cavalry Brigade"])
	g2.factions.BR.hand.push(d.card_name["Massed Grenadiers"])
	// 先让 BR 打 Massed Grenadiers（g 卡，战斗卡阶段）
	if (g2.state === "battle") {
		let guard2 = 0
		while (g2.state === "battle" && guard2 < 10) {
			guard2++
			const c = g2.combat
			if (c.done) break
			if (c.card_phase) {
				const actor = c.card_phase === c.att_faction ? "French" : "Allied"
				if (c.card_phase === g2.combat.def_faction) {
					g2 = r.action(g2, "Allied", "play_battle_card", d.card_name["Massed Grenadiers"])
				}
				g2 = r.action(g2, actor, "skip_battle_cards")
			} else break
		}
	}
	if (g2.state === "battle_response") {
		const acts2 = r.view(g2, "French").actions || {}
		const rc2 = Array.isArray(acts2.response_card) ? acts2.response_card : []
		if (rc2.includes(d.card_name["The Cavalry Brigade"])) {
			g2 = r.action(g2, "French", "response_card", d.card_name["The Cavalry Brigade"])
			assert(g2.state === "cb_choice", "骑兵旅 → cb_choice（弃卡场景）")
			g2 = r.action(g2, "French", "cb_discard")
			assert(g2.state === "cb_discard", "进入弃卡选择")
			const acts3 = r.view(g2, "French").actions || {}
			const pc = Object.keys(acts3).find((k) => k === "cb_pick")
			assert(!!pc, "可弃敌军战斗卡")
			g2 = r.action(g2, "French", pc, Array.isArray(acts3[pc]) ? acts3[pc][0] : undefined)
			assert(!g2.combat.battle_cards.def.includes(d.card_name["Massed Grenadiers"]), "敌军战斗卡被弃")
			assert(!g2.combat.battle_cards.att.includes(d.card_name["The Cavalry Brigade"]), "弃卡选项不注册己方卡")
		} else {
			console.log("  （跳过：弃卡场景 BR 未打 Massed Grenadiers）")
		}
	}

	// Lancers 抵消
	let g3 = make_cp(203)
	g3 = force_battle(g3)
	g3.factions.FS.hand.push(d.card_name["The Cavalry Brigade"])
	g3.factions.BR.hand.push(d.card_name["Lancers"])
	if (g3.state === "battle") {
		let guard3 = 0
		while (g3.state === "battle" && guard3 < 10) {
			guard3++
			const c = g3.combat
			if (c.done) break
			if (c.card_phase) {
				const actor = c.card_phase === c.att_faction ? "French" : "Allied"
				if (c.card_phase === g3.combat.def_faction) {
					g3 = r.action(g3, "Allied", "play_battle_card", d.card_name["Lancers"])
				}
				g3 = r.action(g3, actor, "skip_battle_cards")
			} else break
		}
	}
	if (g3.state === "battle_response") {
		const acts4 = r.view(g3, "French").actions || {}
		const rc4 = Array.isArray(acts4.response_card) ? acts4.response_card : []
		assert(!rc4.includes(d.card_name["The Cavalry Brigade"]), "Lancers 抵消：骑兵旅不可打（被过滤）")
		g3 = r.action(g3, "French", "pass_response")
	} else {
		console.log("  （跳过：Lancers 场景未到响应阶段）")
	}
}

// ---------- 2. Sieze the High Ground ----------
console.log("== Sieze the High Ground ==")
{
	let g = make_cp(204)
	g = force_battle(g)
	if (g.state === "battle") {
		g.factions.FS.hand.push(d.card_name["Sieze the High Ground"])
		let guard = 0
		while (g.state === "battle" && guard < 10) {
			guard++
			if (g.combat.card_phase === "FS") {
				const v = r.view(g, "French")
				const acts = v.actions || {}
				const args = Array.isArray(acts.play_battle_card) ? acts.play_battle_card : []
				assert(args.includes(d.card_name["Sieze the High Ground"]), "首轮可打高地卡")
				g = r.action(g, "French", "play_battle_card", d.card_name["Sieze the High Ground"])
				assert(g.state === "hg_choice", `高地 → hg_choice（${g.state}）`)
				const hg = g.hg_duel
				assert(!!hg && !!hg.winner, "对决已结算")
				const winner_role = hg.winner === "FS" || hg.winner === "FN" ? "French" : "Allied"
				g = r.action(g, winner_role, "hg_dice")
				assert(g.combat.hg_bonus === hg.winner, "胜者 +3 骰已记录")
				assert(g.state === "battle" || g.state === "battle_response", `选择后继续（${g.state}）`)
				break
			}
			g = r.action(g, "French", "skip_battle_cards")
		}
	} else {
		console.log("  （跳过：高地场景未触发战斗）")
	}
}

// ---------- 3. Another Day of Battle ----------
console.log("== Another Day of Battle ==")
{
	let g = make_cp(205)
	// 直接构造一个已结束但未溃败的战斗（end_round 时机触发条件）
	const cr = d.space_name["Ciudad Rodrigo"]
	const br_unit = g.pieces.find((p) => p.kind === "unit" && p.faction === "BR" && p.space === 0)
	br_unit.space = cr
	const fs_unit = g.pieces.find((p) => p.kind === "unit" && p.faction === "FS" && p.space === 0)
	fs_unit.space = cr
	g.combat = {
		space: cr, att_faction: "FS", def_faction: "BR", edge_type: null,
		round: 1, cum_att_loss: 1, cum_def_loss: 0, cum_att_disrupt: 0, cum_def_disrupt: 0,
		round_att_elim: 1, round_def_elim: 0, round_def_disrupt: 0,
		elim_pool: {}, winner: "att", routed: false, overrun: false, done: true,
		battle_cards: { att: [], def: [] }, card_phase: null, response: null,
	}
	g.factions.BR.hand.push(d.card_name["Another Day of Battle"])
	g.state = "battle_response"
	g.active = "Both"
	g.combat.response = { timing: "dice", for_faction: "FS", done: {} }
	// 双方 pass → advance_after_response("dice") → 未溃败 → end_round 响应
	g = r.action(g, "French", "pass_response")
	g = r.action(g, "Allied", "pass_response")
	// end_round 时机：从攻方 FS 开始，pass 后轮到 BR
	g = r.action(g, "French", "pass_response")
	// BR 手牌有 Another Day 应可见
	const v = r.view(g, "Allied")
	const acts = v.actions || {}
	const rc = Array.isArray(acts.response_card) ? acts.response_card : []
	assert(rc.includes(d.card_name["Another Day of Battle"]), "end_round 时机可打 Another Day")
	const round_before = g.combat.round
	g = r.action(g, "Allied", "response_card", d.card_name["Another Day of Battle"])
	if (g.state === "another_day_intercept") {
		g = r.action(g, "Allied", "end_another_day")
	}
	assert(g.state === "battle_response" || g.state === "battle", `续战后继续（${g.state}）`)
	const c2 = g.combat
	assert(c2.done === false && !c2.routed, "战斗重置：未结束未溃败")
	assert(c2.round === round_before - 1, "轮次回退（下一轮 battle_round 自增回原轮）")
}

console.log(failed ? `\n结果：${failed} 项失败` : "\n结果：全部通过")
process.exit(failed ? 1 : 0)
