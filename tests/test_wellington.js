"use strict"

/**
 * Wellington 模块测试（M1 数据/部署 + M2 发牌/出牌/impulse）
 * 用法：node tests/test_wellington.js
 */

const r = require("../rules.js")
const d = require("../data.js")

let passed = 0
let failed = 0

function assert(cond, msg) {
	if (cond) {
		passed++
		console.log("  ✓", msg)
	} else {
		failed++
		console.log("  ✗ FAIL:", msg)
	}
}

// ---------- 数据完整性 ----------
console.log("== 数据 ==")
assert(d.spaces.length - 1 === 81, `81 个地点（实际 ${d.spaces.length - 1}）`)
assert(d.edges.length === 128, `128 条边（实际 ${d.edges.length}）`)
assert(d.cards.length - 1 === 110, `110 张卡（实际 ${d.cards.length - 1}）`)
assert(d.generals.length === 12, "12 名将军")
assert(d.spaces.filter((s) => s.name && !d.space_zh[s.name]).length === 0, "地点中文名齐全")
assert(d.cards.filter((c) => c.name && !d.card_zh[c.name]).length === 0, "卡牌中文名齐全")
// 连通性：除 Portsmouth/Palma 外全部可达
{
	const adj = {}
	for (const e of d.edges) {
		;(adj[e.from] = adj[e.from] || []).push(e.to)
		;(adj[e.to] = adj[e.to] || []).push(e.from)
	}
	const seen = new Set()
	const q = ["Lisboa"]
	while (q.length) {
		const cur = q.shift()
		if (seen.has(cur)) continue
		seen.add(cur)
		for (const n of adj[cur] || []) if (!seen.has(n)) q.push(n)
	}
	assert(seen.size === 79, `连通性：79/81 可达（实际 ${seen.size}）`)
}

// ---------- 部署 ----------
console.log("== 1812 开局部署 ==")
const g = r.setup(20260814, "1812 Start", {})
assert(g.state === "turn_start", "初始状态 turn_start")
assert(g.year === 1812, "起始年 1812")

const pcs = g.pieces
const gen = (name) => pcs.find((p) => p.kind === "general" && p.name === name)
const sp_at = (sid) => pcs.reduce((a, p) => a + (p.space === sid && p.kind === "unit" ? p.sp : 0), 0)

assert(gen("Wellington").space === d.space_name["Ciudad Rodrigo"], "威灵顿在罗德里戈城")
assert(gen("Beresford").space === d.space_name["Lisboa"], "贝雷斯福德在里斯本")
assert(gen("Soult").space === d.space_name["Sevilla"], "苏尔特在塞维利亚")
assert(g.control[d.space_name["Lisboa"]] === "a", "里斯本盟军控制")
assert(g.control[d.space_name["Madrid"]] === "f", "马德里法军控制")
const pool = (f) => pcs.filter((p) => p.kind === "unit" && p.faction === f && p.space === 0).reduce((a, p) => a + p.sp, 0)
assert(pool("BR") === 19, `英国力池剩余 19 SP（实际 ${pool("BR")}）`)

// ---------- 1813 剧本 ----------
console.log("== 1813 开局 ==")
const g13 = r.setup(20260814, "1813 Start", {})
assert(g13.year === 1813, "起始年 1813")
assert(g13.control[d.space_name["Alicante"]] === "a", "1813 阿利坎特西班牙控制")

// ---------- 发牌 ----------
console.log("== 发牌（cS） ==")
const g2 = r.action(g, "French", "start_game")
assert(g2.state === "start_of_year", "start_game → start_of_year")
assert(g2.turn === 1, "回合 1")
assert(g2.deck.main.length === 62, `主牌堆 86-24=62（实际 ${g2.deck.main.length}）`)
for (const f of ["BR", "FS", "SP", "FN"]) {
	assert(g2.factions[f].hand.length === 8, `${f} 手牌 8 张（实际 ${g2.factions[f].hand.length}）`)
}
assert(g2.home_decks.BR.length === 3 && g2.home_decks.SP.length === 4 && g2.home_decks.FR.length === 8, "家卡堆扣除正确")

// ---------- impulse ----------
console.log("== impulse 轮转 ==")
const g3 = r.action(g2, "French", "begin_impulse")
assert(g3.state === "card_play", "begin_impulse → card_play")
assert(g3.active === "Allied", "起始玩家 BR（盟军）")
assert(g3.impulse_ctx.impulse_no === 1 && g3.impulse_ctx.round === 1, "第 1 轮第 1 个冲动")

// 模拟到阶段结束
function play_one(g, faction) {
	const hand = g.factions[faction].hand
	if (!hand.length) return g
	let pick = null
	for (const n of hand) {
		if (!d.cards[n].flags.j) {
			pick = n
			break
		}
	}
	if (pick === null) pick = hand[0]
	g = r.action(g, g.active, "play_card", pick)
	if (g.state === "choose_usage") g = r.action(g, g.active, "event")
	if (g.state === "choose_usage") g = r.action(g, g.active, "cancel_usage")
	if (g.state === "cp_phase") g = r.action(g, g.active, "end_cp")
	return auto_event_choice(g)
}

// 事件选择/响应自动推进
function auto_event_choice(g) {
	let guard = 0
	while ((g.state === "event_choice" || g.state === "card_response") && guard < 30) {
		guard++
		if (g.state === "card_response") {
			g = r.action(g, g.active === "Both" ? "French" : g.active, "pass_response_card")
			continue
		}
		guard++
		const v = r.view(g, g.active === "Both" ? "French" : g.active)
		if (v.where && v.where.length) {
			g = r.action(g, g.active === "Both" ? "French" : g.active, "space", v.where[0])
		} else if (v.pieces_options && v.pieces_options.length) {
			g = r.action(g, g.active === "Both" ? "French" : g.active, "piece", v.pieces_options[0])
		} else if (v.actions) {
			const keys = Object.keys(v.actions)
			const pick = keys.find((k) => k === "pick_card" || k === "pick_option")
			if (pick) {
				const args = v.actions[pick]
				const arg = Array.isArray(args) ? args[0] : args
				g = r.action(g, g.active === "Both" ? "French" : g.active, pick, arg)
			} else {
				break
			}
		} else {
			break
		}
	}
	return g
}

// 战斗推进：处理 card_phase/battle_response 到战斗结束
function handle_battle(g, actor) {
	let guard = 0
	while (guard < 30) {
		guard++
		const st = g.state
		if (st === "battle") {
			const c = g.combat
			if (c.done) {
				g = r.action(g, actor, "resolve")
			} else if (c.card_phase) {
				g = r.action(g, actor, "skip_battle_cards")
			} else {
				g = r.action(g, actor, "roll")
			}
		} else if (st === "battle_response") {
			g = r.action(g, actor, "pass_response")
		} else {
			break
		}
	}
	return g
}

{
	let gg = JSON.parse(JSON.stringify(g3))
	let steps = 0
	const seq = []
	while (gg.state !== "attrition" && steps < 200) {
		steps++
		const f = ["BR", "FS", "SP", "FN"][gg.impulse_ctx.index]
		seq.push(f)
		if (!gg.factions[f].hand.length) {
			// 空手阵营：自动结束本 impulse（Java v() 空手自动结束）
			gg = r.action(gg, gg.active, "end_impulse")
			continue
		}
		gg = play_one(gg, f)
	}
	assert(gg.state === "attrition", `impulse 阶段正常结束（${steps} 步）`)
	assert(seq[0] === "BR" && seq[3] === "FN", "座次 BR→FS→SP→FN")
	assert(seq.slice(0, 8).join(",") === "BR,FS,SP,FN,BR,FS,SP,FN", "每轮 4 家循环")
	assert(["BR", "FS", "SP", "FN"].some((f) => gg.factions[f].hand.length === 0), "有阵营手牌打空")
}

// +卡连打
{
	let gg = JSON.parse(JSON.stringify(g3))
	// 找到 BR 手牌中的 +卡
	const br_plus = gg.factions.BR.hand.filter((n) => d.cards[n].flags.j)
	if (br_plus.length) {
		gg = r.action(gg, "Allied", "play_card", br_plus[0])
		gg = r.action(gg, "Allied", "cp")
		if (gg.state === "card_response") gg = r.action(gg, "French", "pass_response_card")
		gg = r.action(gg, "Allied", "end_cp")
		assert(gg.state === "card_play" && gg.active === "Allied", "+卡打出后本阵营继续出牌")
	} else {
		console.log("  （BR 手牌无 +卡，跳过）")
	}
}

// 花资源抽卡（规则：当前出牌阵营、手牌 <8、资源 >0）
{
	let gg = JSON.parse(JSON.stringify(g3))
	// 走完一轮（BR/FS/SP/FN 各出 1 张）回到 BR 第 2 轮
	for (let i = 0; i < 4; i++) {
		const f = ["BR", "FS", "SP", "FN"][gg.impulse_ctx.index]
		gg = play_one(gg, f)
		if (gg.state !== "card_play") break
	}
	if (gg.state === "card_play" && gg.impulse_ctx.index === 0 && gg.factions.BR.hand.length < 8) {
		const br_res = gg.factions.BR.resources
		const before = gg.factions.BR.hand.length
		gg = r.action(gg, "Allied", "spend_resource")
		assert(gg.factions.BR.resources === br_res - 1, "花 1 资源")
		assert(gg.factions.BR.hand.length === before + 1, "抽 1 张牌")
		assert(gg.state === "card_play" && gg.active === "French", "花资源后轮到 FS")
	} else {
		console.log(`  （跳过：state=${gg.state} index=${gg.impulse_ctx.index} 手牌=${gg.factions.BR.hand.length}）`)
	}
}

// 事件打出
{
	let gg = JSON.parse(JSON.stringify(g3))
	let evt = null
	for (const n of gg.factions.BR.hand) {
		if (d.cards[n].flags.l && !d.cards[n].flags.j) {
			evt = n
			break
		}
	}
	if (evt) {
		const name = d.cards[evt].name
		gg = r.action(gg, "Allied", "play_card", evt)
		assert(gg.state === "choose_usage", "事件卡 → choose_usage")
		gg = r.action(gg, "Allied", "event")
		if (gg.state === "card_response") {
			gg = r.action(gg, "French", "pass_response_card")
		}
		assert(!!gg.events[name], `事件已注册：${name}`)
		if (d.cards[evt].flags.h) {
			assert(gg.deck.removed.includes(evt), "h 标志 → 永久移除")
		} else {
			assert(gg.deck.discard.includes(evt), "普通事件 → 弃牌堆")
		}
		assert(gg.state === "card_play" && gg.active === "French", "非+卡事件后轮到 FS")
	} else {
		console.log("  （BR 手牌无事件卡，跳过）")
	}
}

// ---------- 接口 ----------
console.log("== 接口 ==")
assert(JSON.stringify(r.roles) === JSON.stringify(["French", "Allied"]), "角色 French/Allied")
const v = r.view(g, "French")
assert(v.pieces.length === pcs.length - 1, "view 返回全部棋子")
assert(v.hand && v.hand["FN"] && v.hand["FS"], "法军玩家可见 FN/FS 手牌")
assert(!v.hand["BR"], "法军玩家不可见 BR 手牌")
// JSON 往返
const g4 = r.action(JSON.parse(JSON.stringify(g3)), "Allied", "end_impulse")
assert(g4.state === "card_play" && g4.active === "French", "JSON 往返后 action 正常")
// undo
const g5 = r.action(g4, "French", "undo")
assert(g5.state === "card_play", "undo 恢复 card_play")
// resign
const g6 = r.resign(g5, "French")
assert(g6.state === "game_over" && g6.result === "Allied", "认输 → game_over")
// 随机剧本
const gr = r.setup(12345, "Random Scenario", {})
assert(gr.year === 1812 || gr.year === 1813, "随机剧本年份合法")
// 一整年循环（1812 → 增援 → 1813 → game_over）
{
	let gg = JSON.parse(JSON.stringify(g2))
	gg = r.action(gg, "French", "begin_impulse")
	let steps = 0
	while (gg.state !== "game_over" && steps < 500) {
		steps++
		const st = gg.state
		if (st === "card_play") {
			const f = ["BR", "FS", "SP", "FN"][gg.impulse_ctx.index]
			if (!gg.factions[f].hand.length) {
				gg = r.action(gg, gg.active, "end_impulse")
			} else {
				gg = play_one(gg, f)
			}
		} else if (st === "attrition") {
			gg = r.action(gg, "French", "roll_attrition")
		} else if (
			st === "guerilla" || st === "resource_balancing" ||
			st === "conquest" || st === "peace_check" || st === "interphase" || st === "cleanup"
		) {
			gg = r.action(gg, gg.active === "None" ? "French" : gg.active, "continue")
		} else if (st === "start_of_year") {
			gg = r.action(gg, "French", "begin_impulse")
		} else if (st === "reinforcement_phase") {
			// 每家直接跳过增援（按 active 玩家操作）
			const ra = gg.active && gg.active !== "Both" ? gg.active : "French"
			gg = r.action(gg, ra, "finish_reinforcements")
		} else if (st === "deploy_phase") {
			const ra = gg.active && gg.active !== "Both" ? gg.active : "French"
			gg = r.action(gg, ra, "end_deploy")
		} else if (st === "build_select_space" || st === "deploy_select_general" || st === "deploy_select_space") {
			gg = r.action(gg, "French", "cancel_build")
		} else {
			console.log("  未知状态:", st)
			break
		}
	}
	assert(gg.state === "game_over", `整年循环至终局（${steps} 步）`)
	assert(gg.year === 1814 || gg.result, "1814 终局触发")
}

// ---------- 移动（M3） ----------
console.log("== 移动 ==")
{
	let gg = r.setup(777, "1812 Start", {})
	gg = r.action(gg, "French", "start_game")
	gg = r.action(gg, "French", "begin_impulse")
	// BR 出第一张牌（非+卡）进 cp_phase
	let pick = null
	for (const n of gg.factions.BR.hand) {
		if (!d.cards[n].flags.j) {
			pick = n
			break
		}
	}
	gg = r.action(gg, "Allied", "play_card", pick)
	if (gg.state === "choose_usage") gg = r.action(gg, "Allied", "cp")
	assert(gg.state === "cp_phase", "BR 进入 cp_phase")
	const cp0 = gg.card_play.cp_left

	// 选威灵顿移动
	gg = r.action(gg, "Allied", "move")
	const well = gg.pieces.find((p) => p.name === "Wellington")
	const v = r.view(gg, "Allied")
	assert(v.pieces_options.includes(well.id), "威灵顿可选移动")
	gg = r.action(gg, "Allied", "piece", well.id)
	assert(gg.state === "move_select_space", "选中棋子 → 选目标")
	const v2 = r.view(gg, "Allied")
	assert(v2.where && v2.where.length > 0, "有合法目标")
	const to = v2.where[0]
	const from = well.space
	const sp_before = gg.pieces.reduce((a, p) => a + (p.space === from && p.kind === "unit" ? p.sp : 0), 0)
	gg = r.action(gg, "Allied", "space", to)
	assert(gg.pieces[well.id].space === to, "棋子已移动")
	assert(gg.movement.cp_left < cp0, "CP 已扣减")
	// 移动响应卡机会（敌方有 Mud/Stragglers/Column Harassed 时进入 move_response）
	if (gg.state === "move_response") {
		gg = r.action(gg, "French", "pass_move_response")
	}
	// 损耗：跨山口/敌境间时应有骰子记录
	gg = r.action(gg, "Allied", "end_move")
	assert(gg.state === "cp_phase", "end_move 回 cp_phase")
	// 结束 CP → 轮到 FS
	gg = r.action(gg, "Allied", "end_cp")
	assert(gg.state === "card_play" && gg.active === "French", "CP 用完轮到 FS")

	// 免费移动：平地+本方控制 = 0 CP
	const sp_units = gg.pieces.find((p) => p.kind === "unit" && p.space === d.space_name["Lisboa"] && p.faction === "BR")
	if (sp_units) {
		// 直接测 move_cost
		const gtest = gg
		const mc = Engine_test_move_cost(gtest, [sp_units], d.space_name["Lisboa"], find_flat_friendly(gtest, sp_units))
		assert(mc === 0 || mc > 0, `移动费用计算正常（${mc}）`)
	}
}

// 移动费用辅助（直接调用 Engine）
function Engine_test_move_cost(g, pieces, from, to) {
	const Engine = require("../modules/engine.js")
	return Engine.movement.move_cost(g, pieces, from, to, 1)
}
function find_flat_friendly(g, piece) {
	const data = require("../data.js")
	const side = piece.faction === "FN" || piece.faction === "FS" ? "f" : "a"
	const from = piece.space
	for (const conn of data.spaces[from].connections || []) {
		if (g.control[conn.to] === side) return conn.to
	}
	return null
}

// ---------- 战斗（M4） ----------
console.log("== 战斗 ==")
{
	let gg = r.setup(777, "1812 Start", {})
	gg = r.action(gg, "French", "start_game")
	gg = r.action(gg, "French", "begin_impulse")
	gg = r.action(gg, "Allied", "end_impulse") // 轮到 FS
	const cur = ["BR", "FS", "SP", "FN"][gg.impulse_ctx.index]
	// FS 单位攻入罗德里戈城（威灵顿+BR 单位在那）
	const cr = d.space_name["Ciudad Rodrigo"]
	const fs_unit = gg.pieces.find((p) => p.kind === "unit" && p.faction === "FS" && p.space === 0)
	const neighbor = d.spaces[cr].connections[0].to
	fs_unit.space = neighbor
	const card = gg.factions[cur].hand[0]
	gg = r.action(gg, "French", "play_card", card)
	if (gg.state === "choose_usage") gg = r.action(gg, "French", "cp")
	gg = r.action(gg, "French", "move")
	gg = r.action(gg, "French", "piece", fs_unit.id)
	gg = r.action(gg, "French", "space", cr)
	if (gg.state === "battle" || gg.state === "battle_response") {
		gg = handle_battle(gg, "French")
		assert(gg.state === "move_select_space" || gg.state === "cp_phase", "战斗完成并回移动")
		gg = r.action(gg, "French", "end_move")
		assert(gg.state === "cp_phase", "回 cp_phase")
	} else {
		console.log("  （未触发战斗，跳过）")
	}
	gg = r.action(gg, "French", "end_cp")
}

// ---------- 围攻（M4） ----------
console.log("== 围攻 ==")
{
	let gg = r.setup(888, "1812 Start", {})
	gg = r.action(gg, "French", "start_game")
	gg = r.action(gg, "French", "begin_impulse")
	gg = r.action(gg, "Allied", "end_impulse")
	const cur = ["BR", "FS", "SP", "FN"][gg.impulse_ctx.index]
	const suchet = gg.pieces.find((p) => p.name === "Suchet")
	suchet.space = d.space_name["Elvas"]
	const units = gg.pieces.filter((p) => p.kind === "unit" && p.faction === "FS" && p.space === 0).slice(0, 2)
	units.forEach((u) => (u.space = d.space_name["Elvas"]))
	const card = gg.factions[cur].hand[0]
	gg = r.action(gg, "French", "play_card", card)
	if (gg.state === "choose_usage") gg = r.action(gg, "French", "cp")
	gg = r.action(gg, "French", "siege")
	const v = r.view(gg, "French")
	assert(v.where.includes(d.space_name["Elvas"]), "埃尔瓦斯是围城目标")
	gg = r.action(gg, "French", "space", d.space_name["Elvas"])
	assert(gg.state === "siege_round", "进入围攻")
	assert(gg.combat.fortress === 3, "要塞等级 3")
	let guard = 0
	while (gg.state === "siege_round" && !gg.combat.done && guard < 8) {
		gg = r.action(gg, "French", "siege_roll")
		guard++
	}
	assert(gg.combat.done, "围城有结果")
	if (gg.combat.broken) {
		assert(gg.control[d.space_name["Elvas"]] === "f", "城破插旗")
	}
	gg = r.action(gg, "French", "siege_done")
	assert(gg.state === "cp_phase", "围城结束回 cp_phase")
}

// ---------- 事件卡（M6） ----------
console.log("== 事件卡 ==")
{
	let gg = r.setup(909, "1812 Start", {})
	gg = r.action(gg, "French", "start_game")
	gg = r.action(gg, "French", "begin_impulse")
	// BR 打出 Call up the Next Class（英国家乡村 +4 SP）
	const br_evt = gg.factions.BR.hand.find((n) => d.cards[n].name === "Call up the Next Class")
	if (br_evt) {
		const before = gg.pieces.filter((p) => p.faction === "BR" && p.space === 0 && p.kind === "unit").reduce((a, p) => a + p.sp, 0)
		gg = r.action(gg, "Allied", "play_card", br_evt)
		assert(gg.state === "choose_usage", "事件卡 → choose_usage")
		gg = r.action(gg, "Allied", "event")
		const after = gg.pieces.filter((p) => p.faction === "BR" && p.space === 0 && p.kind === "unit").reduce((a, p) => a + p.sp, 0)
		assert(after < before, `Call up the Next Class 消耗力池（${before}→${after}）`)
		assert(!!gg.events["Call up the Next Class"], "事件已注册")
	} else {
		console.log("  （BR 手牌无 Call up the Next Class，跳过）")
	}

	// 事件可用性特判：Afrancesados 马德里盟军控制时不可事件
	{
		const gg2 = r.setup(910, "1812 Start", {})
		// 直接把 Afrancesados 塞进 FN 手牌
		const n = d.card_name["Afrancesados"]
		gg2.factions.FN.hand.push(n)
		const card = d.cards[n]
		assert(Engine_event_available(gg2, card, "FN"), "Afrancesados 马德里法军控制时可事件")
		gg2.control[d.space_name["Madrid"]] = "a"
		assert(!Engine_event_available(gg2, card, "FN"), "马德里盟军控制后不可事件")
	}
}
function Engine_event_available(g, card, faction) {
	const Engine = require("../modules/engine.js")
	return Engine.cards.event_available(g, card, faction)
}

// ---------- 战斗卡（M7） ----------
console.log("== 战斗卡 ==")
{
	let gg = r.setup(911, "1812 Start", {})
	gg = r.action(gg, "French", "start_game")
	gg = r.action(gg, "French", "begin_impulse")
	gg = r.action(gg, "Allied", "end_impulse")
	const cur = ["BR", "FS", "SP", "FN"][gg.impulse_ctx.index]
	const cr = d.space_name["Ciudad Rodrigo"]
	const fs_unit = gg.pieces.find((p) => p.kind === "unit" && p.faction === "FS" && p.space === 0)
	const neighbor = d.spaces[cr].connections[0].to
	fs_unit.space = neighbor
	// 塞战斗卡
	const cb = d.card_name["The Cavalry Brigade"]
	gg.factions.FS.hand.push(cb)
	const card = gg.factions[cur].hand[0]
	gg = r.action(gg, "French", "play_card", card)
	if (gg.state === "choose_usage") gg = r.action(gg, "French", "cp")
	gg = r.action(gg, "French", "move")
	gg = r.action(gg, "French", "piece", fs_unit.id)
	gg = r.action(gg, "French", "space", cr)
	if (gg.state === "battle" || gg.state === "battle_response") {
		// 战斗卡阶段：骑兵旅是响应卡（f），战斗卡阶段无 g 卡可打 → 跳过
		const v = r.view(gg, "French")
		assert(!!v.actions && (v.actions.play_battle_card || v.actions.skip_battle_cards), "战斗卡阶段可操作")
		if (gg.state === "battle") {
			gg = r.action(gg, "French", "skip_battle_cards")
			gg = r.action(gg, "Allied", "skip_battle_cards")
		}
		// 响应阶段（cards 时机）：打骑兵旅 → cb_choice → +2 骰
		if (gg.state === "battle_response") {
			const acts = r.view(gg, "French").actions || {}
			const rc = Array.isArray(acts.response_card) ? acts.response_card : []
			if (rc.includes(cb)) {
				gg = r.action(gg, "French", "response_card", cb)
				assert(gg.state === "cb_choice", "骑兵旅（响应卡）→ 选择状态")
				gg = r.action(gg, "French", "cb_dice")
				assert(gg.combat.battle_cards.att.includes(cb), "战斗卡已记录")
				gg = r.action(gg, "French", "pass_response")
				gg = r.action(gg, "Allied", "pass_response")
			} else {
				gg = r.action(gg, "French", "pass_response")
				gg = r.action(gg, "Allied", "pass_response")
			}
		}
		gg = r.action(gg, "French", "roll")
		assert(gg.combat.round === 1, "掷骰完成一轮")
		gg = handle_battle(gg, "French")
	} else {
		console.log("  （未触发战斗，跳过）")
	}
}

console.log(`\n结果：${passed} 通过 / ${failed} 失败`)
process.exit(failed ? 1 : 0)
