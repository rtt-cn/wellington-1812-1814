"use strict"

/**
 * cards：卡牌系统
 * - pred[name]：事件可用性判定（默认 l 标志；特判卡覆盖）
 * - effects[name]：事件效果执行（M6 分批填充）
 * - 出牌流程：card_from_hand → 事件/CP → 响应（M7）→ 执行 → 移除/洗牌/注册
 *
 * 卡名是唯一业务键（Java 事件注册按卡名精确匹配）
 */

module.exports = function (Engine) {
	const { data, constants: S, utils } = Engine
	const exports = {}

	// 卡数据
	const card_of = (n) => data.cards[n]

	// ---------- 事件可用性（e(gy) 判定；M6 特判） ----------
	const pred = {}

	// #105 Afrancesados：马德里被英/西控制时不可作事件
	pred["Afrancesados"] = (game, faction) => {
		if (Engine.map.controller(game, Engine.map.MADRID) !== "f") {
			return { ok: false, reason: "马德里已被盟军控制" }
		}
		return true
	}

	// #101 German Conscripts：Russian Front 已打则不可作事件
	pred["German Conscripts"] = (game, faction) => {
		if (game.events["Russian Front"]) {
			return { ok: false, reason: "俄国前线已打出" }
		}
		return true
	}

	// #34 Sieze the Initiative：仅事件（行动轮开始前 3 CP 先发冲动），不可作 CP
	pred["Sieze the Initiative"] = (game, faction) => true

	// #88 Partisans：无标志卡，按真实规则可作事件
	pred["Partisans"] = (game, faction) => true

	// #109 'Duke of Damnation'：苏尔特（若在场）才可作事件
	pred["'Duke of Damnation'"] = (game, faction) => {
		const soult = game.pieces.find((p) => p.kind === "general" && p.name === "Soult" && p.space > 0)
		return soult ? true : { ok: false, reason: "苏尔特不在场" }
	}

	// #50 Extended Campaign：手牌为空时才能打出
	pred["Extended Campaign"] = (game, faction) => {
		const hands = [S.BR, S.FN, S.FS, S.SP]
		const total = hands.reduce((a, f) => a + game.factions[f].hand.length, 0)
		return total === 0 ? true : { ok: false, reason: "手牌未打空" }
	}

	// 仅事件卡（不可作 CP）：Sieze the Initiative
	const ONLY_EVENT = { "Sieze the Initiative": true }
	exports.only_event = ONLY_EVENT

	// #17 Portuguese Unrest：q=f（帮法军），盟军打需确认（简化：允许）
	// #39 Royalist Dissent：q=a
	// #77 War Without End：Interphase 时 Rem（flags 检查）

	function event_available(game, card, faction) {
		if (pred[card.name]) {
			const r = pred[card.name](game, faction)
			if (r && r.ok === false) return false
			if (r === false) return false
			return true
		}
		return !!card.flags.l
	}

	// ---------- 事件效果（M6 分批填充） ----------
	const effects = {}

	// 辅助：空间内某侧（'f'/'a'）或某阵营的 SP 总数
	function sp_of_side_in_space(game, sid, sideOrFaction) {
		let total = 0
		for (let i = 1; i < game.pieces.length; i++) {
			const p = game.pieces[i]
			if (p.space !== sid || p.kind !== "unit") continue
			if (sideOrFaction === "f" || sideOrFaction === "a") {
				if (Engine.turn.side_of(p.faction) === sideOrFaction) total += p.sp
			} else if (p.faction === sideOrFaction) {
				total += p.sp
			}
		}
		return total
	}
	function sp_in_space_of(game, faction, sid) {
		return sp_of_side_in_space(game, sid, faction)
	}

	// 辅助：从力池放 n SP 单位到空间
	function place_sp(game, faction, sid, n) {
		let placed = 0
		for (let i = 1; i < game.pieces.length && placed < n; i++) {
			const p = game.pieces[i]
			if (p.kind !== "unit" || p.faction !== faction || p.space !== 0) continue
			if (placed + p.sp > n) continue
			p.space = sid
			placed += p.sp
		}
		return placed
	}

	// 辅助：该阵营家乡（buildNation）且本方控制的未围攻空间
	function home_spaces(game, faction) {
		const side = Engine.turn.side_of(faction)
		const out = []
		for (const s of data.spaces) {
			if (!s.name) continue
			if (s.buildNation !== faction) continue
			if (game.control[s.id] !== side) continue
			if (game.sieges[s.id]) continue
			out.push(s.id)
		}
		return out
	}

	// 辅助：某玩家全部阵营
	function factions_of_role(role) {
		return Engine.setup.factions_of(role)
	}

	// ================= M6 批 1：核心事件 =================

	// #13 Atrocity：本回合己方部队所有战斗 +1 骰（不含攻城）；回合末弃
	effects["Atrocity"] = (game, faction) => {
		Engine.log(game, "  暴行：本回合己方战斗 +1 骰（不计围攻）")
		game.flags_aux.atrocity = faction
	}

	// #17 Portuguese Unrest：本回合英国不得在葡萄牙造兵；永久移除
	effects["Portuguese Unrest"] = (game, faction) => {
		Engine.log(game, "  葡萄牙动乱：英国本回合不得在葡萄牙建造")
		game.flags_aux.portuguese_unrest = true
	}

	// #18 Royal Intervention：从自家家卡堆选 1 张入手 +1 资源
	effects["Royal Intervention"] = (game, faction) => {
		// 简化：从家卡堆取第 1 张（交互选择 M8）
		const stack = game.home_decks[HOME_DECK_OF[faction]]
		if (stack.length) {
			game.factions[faction].hand.push(stack.shift())
			Engine.log(game, "  王室干预：取回 1 张家卡 +1 资源")
		}
		game.factions[faction].resources++
	}

	// #20 La Patrie En Danger：每个法控家乡村 +1 法 SP（北/南各 1），每法方 +1 资源；Rem
	effects["La Patrie En Danger"] = (game, faction) => {
		for (const f of [S.FN, S.FS]) {
			const homes = home_spaces(game, f)
			if (homes.length) {
				const placed = place_sp(game, f, homes[0], 1)
				Engine.log(game, `  祖国在危难中：${f} 家乡村 +${placed} SP`)
			}
			game.factions[f].resources++
		}
	}

	// #37 Hasty Fortress：己控未设防公国放 Hasty Fort 标记
	effects["Hasty Fortress"] = (game, faction) => {
		// 简化：放标记到当前有部队的本方未设防格（交互选择 M8）
		const side = Engine.turn.side_of(faction)
		for (let i = 1; i < game.pieces.length; i++) {
			const p = game.pieces[i]
			if (p.faction === faction && p.space && !data.spaces[p.space].fortress && game.control[p.space] === side && !game.hasty_forts.includes(p.space)) {
				game.hasty_forts.push(p.space)
				Engine.log(game, `  仓促堡垒：${data.space_zh[data.spaces[p.space].name]} 获得要塞 2`)
				break
			}
		}
	}

	// #39 Royalist Dissent：法国家乡村内法军不得移动；Appeal +1；每个法方完成 1 行动轮后 Rem
	effects["Royalist Dissent"] = (game, faction) => {
		Engine.log(game, "  保王党的不满：法国境内法军不得移动")
		game.flags_aux.royalist_dissent = true
		game.flags_aux.appeal = (game.flags_aux.appeal || 0) + 1
	}

	// #44 Turning Movement：己方 1 军团移动 2 公国免截击/损耗（简化：交给移动流程，记录事件）
	effects["Turning Movement"] = (game, faction) => {
		Engine.log(game, "  迂回机动：本回合己方一次移动免损耗")
		game.flags_aux.turning_movement = faction
	}

	// #47 Call up the Next Class：友方家乡村放 4 本国 SP
	effects["Call up the Next Class"] = (game, faction) => {
		const homes = home_spaces(game, faction)
		if (homes.length) {
			const placed = place_sp(game, faction, homes[0], 4)
			Engine.log(game, `  征召下一批兵员：${FACTION_ZH[faction]} 家乡村 +${placed} SP`)
		}
	}

	// #50 Extended Campaign：手牌为空时抽 2 张可立即打 1 张（简化：抽 2）
	effects["Extended Campaign"] = (game, faction) => {
		draw_to_hand(game, faction, 2)
		Engine.log(game, "  战局延长：抽 2 张")
	}

	// #57 House of Rothschild：抽 2 张必须立即打 1 张；先发权行动轮不可打（简化：抽 2）
	effects["House of Rothschild"] = (game, faction) => {
		draw_to_hand(game, faction, 2)
		Engine.log(game, "  罗斯柴尔德家族：抽 2 张")
	}

	// #62 Nationalist Uprising：法控西班牙未设防公国放 2 西 SP（或法控英家乡 2 英 SP）；进攻 +1 骰
	effects["Nationalist Uprising"] = (game, faction) => {
		const side = Engine.turn.side_of(faction)
		const target = side === "a" ? S.FS : S.SP // 简化：盟军打出 → 西 SP；法军打出 → 英 SP
		const sp_target = side === "a" ? S.SP : S.BR
		// 找法控西班牙未设防格
		for (const s of data.spaces) {
			if (!s.name || s.fortress) continue
			if (s.nation !== "SP") continue
			if (game.control[s.id] === "f" && !game.sieges[s.id]) {
				const placed = place_sp(game, sp_target, s.id, 2)
				if (placed) {
					Engine.log(game, `  民族主义起义：${data.space_zh[s.name]} +${placed} SP`)
				}
				break
			}
		}
		game.flags_aux.nationalist_uprising = faction
		Engine.log(game, "  民族主义起义：相关战斗 +1 骰")
	}

	// #63 British Soldiers：英家乡港 4 英 SP + 西家乡港 4 西 SP；各抽 1 卡
	effects["British Soldiers"] = (game, faction) => {
		const br_home = home_spaces(game, S.BR)
		const sp_home = home_spaces(game, S.SP)
		if (br_home.length) {
			const placed = place_sp(game, S.BR, br_home[0], 4)
			Engine.log(game, `  英军士兵：英国 +${placed} SP`)
		}
		if (sp_home.length) {
			const placed = place_sp(game, S.SP, sp_home[0], 4)
			Engine.log(game, `  英军士兵：西班牙 +${placed} SP`)
		}
		draw_to_hand(game, S.BR, 1)
		draw_to_hand(game, S.SP, 1)
	}

	// #65 Palace Intrigue：与别家交换（简化：随机换 1 张）
	effects["Palace Intrigue"] = (game, faction) => {
		const other = faction === S.BR ? S.FN : S.BR
		const other_hand = game.factions[other].hand
		if (other_hand.length) {
			const i = utils.randint(game, other_hand.length)
			const card = other_hand.splice(i, 1)[0]
			game.factions[faction].hand.push(card)
			Engine.log(game, `  宫廷阴谋：从 ${FACTION_ZH[other]} 取 1 张牌`)
		}
	}

	// #69 Descent from the Sea：未设防无守军敌港放 1 英 SP+旗（简化：放 1 SP）
	effects["Descent from the Sea"] = (game, faction) => {
		for (const s of data.spaces) {
			if (!s.name || s.fortress || s.economy === 0) continue
			if (game.control[s.id] === "f" && !game.sieges[s.id]) {
				const placed = place_sp(game, S.BR, s.id, 1)
				if (placed) {
					game.control[s.id] = "a"
					Engine.log(game, `  海上登陆：${data.space_zh[s.name]} 英国插旗 +1 SP`)
				}
				break
			}
		}
	}

	// #72 The Other Wellesley：英/西增援 +1；法方打出则英增援 -1；Rem
	effects["The Other Wellesley"] = (game, faction) => {
		if (Engine.turn.side_of(faction) === "a") {
			Engine.log(game, "  另一位韦尔斯利：英西增援 +1")
			game.flags_aux.other_wellesley = true
		} else {
			Engine.log(game, "  Lord Richard Resigns：英军增援 -1")
			game.flags_aux.lord_richard = true
		}
	}

	// #77 War Without End：免和平骰；征服目标 9；Interphase Rem
	effects["War Without End"] = (game, faction) => {
		Engine.log(game, "  无休止的战争：本回合不掷和平骰，征服目标 9")
		game.flags_aux.war_without_end = true
	}

	// #83 A Change of Plans：指定方随机弃 1 家卡+1 非家卡，再抽 1 卡
	effects["A Change of Plans"] = (game, faction) => {
		const target = faction
		const hand = game.factions[target].hand
		const home_cards = hand.filter((n) => data.cards[n].parent === "CardHomeCard")
		const main_cards = hand.filter((n) => data.cards[n].parent !== "CardHomeCard")
		if (home_cards.length) {
			const i = utils.randint(game, home_cards.length)
			game.deck.removed.push(home_cards[i])
			utils.removeItem(hand, home_cards[i])
		}
		if (main_cards.length) {
			const i = utils.randint(game, main_cards.length)
			game.deck.discard.push(main_cards[i])
			utils.removeItem(hand, main_cards[i])
		}
		draw_to_hand(game, target, 1)
		Engine.log(game, "  计划变更：弃 1 家卡 + 1 非家卡，抽 1 张")
	}

	// #85 All the Emperor's Horses：移除 Dragoons 或 Chasseurs（简化：移除 Chasseurs）；法截击 -1
	effects["All the Emperor's Horses"] = (game, faction) => {
		game.flags_aux.emperor_horses = true
		Engine.log(game, "  皇帝的所有马匹：法军截击/逃跑 -1")
	}

	// #86 The Eagles Come South：已打法家卡洗回；发家卡+4 SP 各法方；Appeal -3；Interphase 后 Rem
	effects["The Eagles Come South"] = (game, faction) => {
		for (const f of [S.FN, S.FS]) {
			// 家卡堆补 1 张（从 removed 中取回法家卡，简化：直接发 1 张）
			const stack = game.home_decks["FR"]
			if (stack.length) {
				game.factions[f].hand.push(stack.shift())
			}
			const homes = home_spaces(game, f)
			if (homes.length) {
				const placed = place_sp(game, f, homes[0], 4)
				Engine.log(game, `  鹰旗南来：${FACTION_ZH[f]} 家卡 1 张 +${placed} SP`)
			}
		}
		game.flags_aux.eagles_come_south = true
	}

	// #89 The Church：抽 2 可立即打 1 张（简化：抽 2）
	effects["The Church"] = (game, faction) => {
		draw_to_hand(game, faction, 2)
		Engine.log(game, "  教会：抽 2 张")
	}

	// #98 The Light Division：指定英将领本回合参战 +1 骰/免费 CP（简化：记录）
	effects["The Light Division"] = (game, faction) => {
		Engine.log(game, "  轻装师：英军将领战斗 +1 骰")
		game.flags_aux.light_division = true
	}

	// #101 German Conscripts：友方家乡村放 4 法 SP
	effects["German Conscripts"] = (game, faction) => {
		const homes = home_spaces(game, faction)
		if (homes.length) {
			const placed = place_sp(game, faction, homes[0], 4)
			Engine.log(game, `  德国新兵：${FACTION_ZH[faction]} +${placed} SP`)
		}
	}

	// #104 Imperial Favor：抽 2 可立即打 1 张；或从保留堆选 1 法家卡 +1 资源（简化：抽 2 +1 资源）
	effects["Imperial Favor"] = (game, faction) => {
		draw_to_hand(game, faction, 2)
		game.factions[faction].resources++
		Engine.log(game, "  皇帝的恩宠：抽 2 张 +1 资源")
	}

	// #105 Afrancesados：西未围攻公国放 2 法 SP；马德里英/西控时不可事件
	effects["Afrancesados"] = (game, faction) => {
		for (const s of data.spaces) {
			if (!s.name || s.fortress) continue
			if (s.nation !== "SP") continue
			if (game.control[s.id] === "f" && !game.sieges[s.id]) {
				const placed = place_sp(game, faction, s.id, 2)
				if (placed) {
					Engine.log(game, `  亲法派：${data.space_zh[s.name]} +${placed} SP`)
				}
				break
			}
		}
	}

	// #106 Dragoons：将领战斗评级 +1；胜战后掷 3 骰 5/6 各 +1 击杀（简化：+1 骰）
	effects["Dragoons"] = (game, faction) => {
		Engine.log(game, "  龙骑兵：法军将领战斗评级 +1")
		game.flags_aux.dragoons = faction
	}

	// #109 'Duke of Damnation'：苏尔特无限移动（简化：+2 移动力，M3 无移动力概念 → 记录）
	effects["'Duke of Damnation'"] = (game, faction) => {
		Engine.log(game, "  “诅咒公爵”：苏尔特可无限移动（简化）")
		game.flags_aux.duke_damnation = true
	}

	// #25 The General Staff：指定方 2 CP 先发冲动 +1 资源（简化：+1 资源）
	effects["The General Staff"] = (game, faction) => {
		game.factions[faction].resources++
		Engine.log(game, "  总参谋部：+1 资源（先发冲动简化）")
	}

	// ================= M6 批 3：强打卡（ops=0，ServerSelect 类） =================

	// #4 Russian Front：法军须移除 5 SP（西班牙代选）；再抽 1 卡；Appeal +2；Rem
	// #5 Disaster on the Rhine：法军须移除 3 SP；再抽 1 卡；Appeal +2
	// #26 Italian Adventure：英国须移除 2 SP；抽卡；Appeal +1
	// #64 Canada Invaded：英国须移除 4 SP；抽卡
	const STRONG_CARDS = {
		"Russian Front": { sp: 5, target: "f", appeal: 2 },
		"Disaster on the Rhine": { sp: 3, target: "f", appeal: 2 },
		"Italian Adventure": { sp: 2, target: "a", appeal: 1 },
		"Canada Invaded": { sp: 4, target: "a", appeal: 0 },
	}

	function maybe_forced_loss(game, faction, card) {
		const sc = STRONG_CARDS[card.name]
		if (!sc) return false
		// 找目标侧在地图上的单位（任意格子）
		const target_side = sc.target
		const has_targets = game.pieces.some((p) => p.kind === "unit" && p.space > 0 && Engine.turn.side_of(p.faction) === target_side)
		if (!has_targets) {
			// 无目标部队：直接豁免
			Engine.log(game, `  对方无部队可移除，强打义务豁免`)
			return false
		}
		game.forced_loss = { sp: sc.sp, side: target_side, appeal: sc.appeal, done: 0, list: [] }
		return true
	}

	effects["Russian Front"] = (game, faction, card) => {
		draw_to_hand(game, faction, 1)
		game.flags_aux.appeal = (game.flags_aux.appeal || 0) + 2
		if (maybe_forced_loss(game, faction, card)) {
			Engine.log(game, `  俄国前线：法军须移除 5 SP（打出方选择）`)
		} else {
			Engine.log(game, "  俄国前线：抽 1 卡，政治征服修正 +2")
		}
	}

	effects["Disaster on the Rhine"] = (game, faction, card) => {
		draw_to_hand(game, faction, 1)
		game.flags_aux.appeal = (game.flags_aux.appeal || 0) + 2
		if (maybe_forced_loss(game, faction, card)) {
			Engine.log(game, `  莱茵河上的灾难：法军须移除 3 SP（打出方选择）`)
		} else {
			Engine.log(game, "  莱茵河上的灾难：抽 1 卡，政治征服修正 +2")
		}
	}

	// #6 Viceroys Overthrown：英、西各随机弃 1 张非家卡；再抽 1 卡；Rem
	effects["Viceroys Overthrown"] = (game, faction) => {
		for (const f of [S.BR, S.SP]) {
			const hand = game.factions[f].hand
			const mains = hand.filter((n) => data.cards[n].parent !== "CardHomeCard")
			if (mains.length) {
				const i = utils.randint(game, mains.length)
				game.deck.discard.push(mains[i])
				utils.removeItem(hand, mains[i])
			}
		}
		draw_to_hand(game, faction, 1)
		Engine.log(game, "  总督被推翻：英西各弃 1 张非家卡，抽 1 卡")
	}

	// #26 Italian Adventure：英国须移除 2 SP；再抽卡；Appeal +1；Rem
	effects["Italian Adventure"] = (game, faction, card) => {
		draw_to_hand(game, faction, 1)
		game.flags_aux.appeal = (game.flags_aux.appeal || 0) + 1
		game.flags_aux.italian_adventure = true
		if (maybe_forced_loss(game, faction, card)) {
			Engine.log(game, `  意大利冒险：英国须移除 2 SP（打出方选择）`)
		} else {
			Engine.log(game, "  意大利冒险：抽 1 卡，政治征服修正 +1")
		}
	}

	// #34 Sieze the Initiative：指定方 3 CP 先发冲动（简化：标记，不计入 + 卡）
	effects["Sieze the Initiative"] = (game, faction) => {
		game.flags_aux.seize_initiative = faction
		Engine.log(game, "  夺取先机：指定方先发冲动（3 CP）")
	}

	// #38 The Emperor Beckons：移除 Young Guard（#99）；法国加成降为 +1；Appeal +1；Rem
	effects["The Emperor Beckons"] = (game, faction) => {
		// 从手牌/弃牌/牌堆移除 #99
		for (const f of [S.BR, S.FN, S.FS, S.SP]) {
			utils.removeItem(game.factions[f].hand, 99)
		}
		utils.removeItem(game.deck.discard, 99)
		utils.removeItem(game.deck.main, 99)
		game.deck.removed.push(99)
		game.flags_aux.young_guard_removed = true
		game.flags_aux.appeal = (game.flags_aux.appeal || 0) + 1
		Engine.log(game, "  皇帝的召唤：青年近卫军移出游戏，政治征服修正 +1")
	}

	// #64 Canada Invaded：英国须移除 4 SP；再抽 1 卡；Rem
	effects["Canada Invaded"] = (game, faction, card) => {
		draw_to_hand(game, faction, 1)
		if (maybe_forced_loss(game, faction, card)) {
			Engine.log(game, `  加拿大被入侵：英国须移除 4 SP（打出方选择）`)
		} else {
			Engine.log(game, "  加拿大被入侵：抽 1 卡")
		}
	}

	// #81 Thunder & Lightning：骰减半/溃败降撤退（dice_pool 已实现，这里仅日志）
	effects["Thunder & Lightning"] = (game, faction) => {
		Engine.log(game, "  雷霆与闪电：双方骰减半，溃败降为撤退")
	}

	const FACTION_ZH = { FN: "北法", FS: "南法", BR: "英国", SP: "西班牙" }
	const HOME_DECK_OF = Engine.turn.HOME_DECK_OF

	// ================= M6 批 2：战斗/响应卡效果 =================
	// 响应卡效果表：name → (game, faction, ctx) 其中 ctx 含战斗上下文
	const response_effects = {}

	// 辅助：空间内某侧（'f'/'a'）部队受损耗（通用损耗：n 骰，6 算损失）
	function attrition_dice(game, faction, sid, dice, five_counts) {
		const rolls = []
		let losses = 0
		for (let i = 0; i < dice; i++) {
			const r = utils.roll_die(game, 6)
			rolls.push(r)
			if (r === 6 || (five_counts && r === 5)) losses++
		}
		if (losses > 0) {
			const removed = remove_sp_from_space(game, faction, sid, losses)
			return { rolls, losses, removed }
		}
		return { rolls, losses: 0, removed: 0 }
	}

	function remove_sp_from_space(game, faction, sid, n) {
		let remaining = n
		let removed = 0
		for (let i = 1; i < game.pieces.length && remaining > 0; i++) {
			const p = game.pieces[i]
			if (p.space !== sid || p.faction !== faction || p.kind !== "unit") continue
			remaining -= p.sp
			removed += p.sp
			p.space = 0
		}
		if (remaining > 0) {
			for (let i = 1; i < game.pieces.length && remaining > 0; i++) {
				const p = game.pieces[i]
				if (p.space !== sid || p.faction !== faction || p.kind !== "general") continue
				remaining--
				removed++
				p.space = 0
			}
		}
		return removed
	}

	// #24 Hand of God：取消刚打出卡效果并弃之；或从别家随机取 1 张非家卡入手
	response_effects["The Hand of God"] = (game, faction, ctx) => {
		if (ctx && ctx.cancel) {
			ctx.cancelled = true
			Engine.log(game, "  上帝之手：取消对方刚打出的卡")
		} else {
			const others = [S.BR, S.FN, S.FS, S.SP].filter((f) => f !== faction)
			for (const f of others) {
				const hand = game.factions[f].hand
				const mains = hand.filter((n) => data.cards[n].parent !== "CardHomeCard")
				if (mains.length) {
					const i = utils.randint(game, mains.length)
					utils.removeItem(hand, mains[i])
					game.factions[faction].hand.push(mains[i])
					Engine.log(game, `  上帝之手：从 ${FACTION_ZH[f]} 取 1 张牌`)
					break
				}
			}
		}
	}

	// #42 Fog of War：立即弃掉敌方刚打的战斗/响应卡
	response_effects["Fog of War: Confusion Reigns at Headquarters"] = (game, faction, ctx) => {
		if (ctx && ctx.target_card !== undefined) {
			ctx.fogged = true
			Engine.log(game, "  战争迷雾：弃掉对方刚打出的卡")
		}
	}

	// #55 Outflanked：取 1 张敌方未结算非家战斗卡改帮己方；或弃 1 张敌方家战斗卡
	response_effects["Outflanked!"] = (game, faction, ctx) => {
		if (ctx && ctx.target_card !== undefined && ctx.from_cards) {
			// 转卡：从敌方已打战斗卡中取一张归己方
			ctx.stolen = ctx.target_card
			Engine.log(game, "  被包抄：夺取对方战斗卡")
		}
	}

	// #48 Rally!：取消一方本战斗全部 5 结果（disrupt）
	response_effects["Rally!"] = (game, faction, ctx) => {
		game.flags_aux.rally = faction
		Engine.log(game, "  重整！：取消本战斗全部扰乱")
	}

	// #49 Rear Guard：取消全部溃败损失（不改战斗结果）
	response_effects["Rear Guard"] = (game, faction, ctx) => {
		game.flags_aux.rear_guard = faction
		Engine.log(game, "  后卫：取消溃败损失")
	}

	// #54 Panic：战败方撤退前全体（含 disrupt）受损耗（6 个起 +1）——延迟到响应阶段结束结算（Rally 可取消）
	response_effects["Panic"] = (game, faction, ctx) => {
		if (ctx && ctx.loser_faction) {
			game.flags_aux.panic_pending = { loser_faction: ctx.loser_faction, space: ctx.space }
			Engine.log(game, `  恐慌：${FACTION_ZH[ctx.loser_faction]} 将受损耗（可被重整取消）`)
		}
	}

	// Panic 延迟结算（响应阶段结束时调用）
	function resolve_panic(game) {
		const pp = game.flags_aux.panic_pending
		if (!pp) return
		delete game.flags_aux.panic_pending
		// Rally/Rear Guard 已打出 → 取消
		if (game.flags_aux.rally || game.flags_aux.rear_guard) {
			Engine.log(game, "  重整/后卫：恐慌损耗被取消")
			return
		}
		const sp = sp_in_space_of(game, pp.loser_faction, pp.space)
		const extra = sp >= 6 ? 1 : 0 // 6 个起 +1
		const result = attrition_dice(game, pp.loser_faction, pp.space, sp + extra, false)
		Engine.log(game, `  恐慌：${FACTION_ZH[pp.loser_faction]} 受损耗（${result.rolls.join(",")} → ${result.removed} SP）`)
	}
	exports.resolve_panic = resolve_panic

	// #31 Sauve qui peut!：战斗轮末指定一方立即受损耗
	response_effects["Sauve qui peut!"] = (game, faction, ctx) => {
		if (ctx && ctx.target_faction) {
			const sp = sp_in_space_of(game, ctx.target_faction, ctx.space)
			const result = attrition_dice(game, ctx.target_faction, ctx.space, sp, false)
			Engine.log(game, `  各自逃命！：${FACTION_ZH[ctx.target_faction]} 受损耗（${result.rolls.join(",")} → ${result.removed} SP）`)
		}
	}

	// #1 Form Square：取消敌军骑兵卡效果；作废敌军 Lancers（骰池已处理：阻止追击）
	response_effects["Form Square"] = (game, faction, ctx) => {
		game.flags_aux.form_square = faction
		Engine.log(game, "  方阵：取消敌军骑兵效果")
	}

	// #61 Lancers：掠夺 +2（combat 已处理）；残兵损耗
	response_effects["Lancers"] = (game, faction, ctx) => {
		Engine.log(game, "  枪骑兵：溃败阈值与掠夺修正生效")
	}

	// #2 The Cavalry Brigade：+2 骰（选择状态）；rout 时溃败降撤退；被 Lancers/Form Square 抵消
	response_effects["The Cavalry Brigade"] = (game, faction, ctx) => {
		if (ctx && ctx.timing === "rout") {
			// 溃败宣布时：对方有 Lancers 在战斗中 → 被抵消
			const c = game.combat
			const enemy_side = faction === c.att_faction ? "def" : "att"
			const enemy_has_lancers = (c.battle_cards[enemy_side] || []).includes(data.card_name["Lancers"])
			if (enemy_has_lancers) {
				Engine.log(game, `  骑兵旅被 Lancers 抵消！`)
				return
			}
			// 溃败降为撤退
			c.routed = false
			Engine.log(game, `  骑兵旅：溃败降为撤退！`)
		} else {
			Engine.log(game, `  骑兵旅：+2 战斗骰`)
		}
	}

	// #7 Loot & Pillage：击溃/消灭敌军后 +1 资源并抽 1 卡
	response_effects["Loot & Pillage"] = (game, faction, ctx) => {
		game.factions[faction].resources++
		draw_to_hand(game, faction, 1)
		Engine.log(game, "  掠夺与洗劫：+1 资源并抽 1 卡")
	}

	// #75 Baggage Train Taken：击溃/消灭敌军后 +1 资源并抽 1 卡
	response_effects["Baggage Train Taken"] = (game, faction, ctx) => {
		game.factions[faction].resources++
		draw_to_hand(game, faction, 1)
		Engine.log(game, "  辎重队被截获：+1 资源并抽 1 卡")
	}

	// #51 To the Death：取消任何陆上逃跑/撤退，敌军须立即再战
	response_effects["To the Death"] = (game, faction, ctx) => {
		if (ctx && ctx.retreat) {
			ctx.retreat_cancelled = true
			Engine.log(game, "  战至最后一刻：取消撤退")
		}
	}

	// #68 Train des Equipages：取消某公国一次损耗；或阻止胜方战后掠夺
	response_effects["Train des Equipages"] = (game, faction, ctx) => {
		if (ctx && ctx.prevent_loot) {
			ctx.loot_blocked = true
			Engine.log(game, "  辎重队：阻止掠夺")
		} else {
			game.flags_aux.train_equipages = true
			Engine.log(game, "  辎重队：取消一次损耗")
		}
	}

	// #43 Dysentery：指定公国敌军受损耗；或对围攻要塞：骰 > 强度即陷落
	response_effects["Dysentery"] = (game, faction, ctx) => {
		Engine.log(game, "  痢疾：敌军受损耗")
		// 简化：找最大敌军聚集格
		let best = null
		let best_sp = 0
		for (const s of data.spaces) {
			if (!s.name) continue
			const enemy_side = Engine.turn.side_of(faction) === "f" ? "a" : "f"
			const sp = sp_of_side_in_space(game, s.id, enemy_side)
			if (sp > best_sp) {
				best_sp = sp
				best = s.id
			}
		}
		if (best !== null && best_sp > 0) {
			const result = attrition_dice(game, null, best, best_sp, false)
			Engine.log(game, `  痢疾：${data.space_zh[data.spaces[best].name]} 受损耗（${result.rolls.join(",")} → ${result.removed} SP）`)
		}
	}

	// #51 Epidemic：对方 1 军队受损耗
	response_effects["Epidemic"] = (game, faction, ctx) => {
		const enemy_side = Engine.turn.side_of(faction) === "f" ? "a" : "f"
		let best = null
		let best_sp = 0
		for (const s of data.spaces) {
			if (!s.name) continue
			const sp = sp_of_side_in_space(game, s.id, enemy_side)
			if (sp > best_sp) {
				best_sp = sp
				best = s.id
			}
		}
		if (best !== null && best_sp > 0) {
			const result = attrition_dice(game, null, best, best_sp, false)
			Engine.log(game, `  流行病：${data.space_zh[data.spaces[best].name]} 受损耗（${result.rolls.join(",")} → ${result.removed} SP）`)
		}
	}

	// #52 Pestilence：围城军队损耗 +1 修正
	response_effects["Pestilence"] = (game, faction, ctx) => {
		const enemy_side = Engine.turn.side_of(faction) === "f" ? "a" : "f"
		for (const sid of Object.keys(game.sieges)) {
			const s = game.sieges[sid]
			if (Engine.turn.side_of(s.besieger) === enemy_side) {
				const sp = sp_of_side_in_space(game, Number(sid), enemy_side)
				const result = attrition_dice(game, null, Number(sid), sp + 1, false)
				Engine.log(game, `  瘟疫：围攻 ${data.space_zh[data.spaces[sid].name]} 的军队受损耗（${result.rolls.join(",")} → ${result.removed} SP）`)
			}
		}
	}

	// #19 Los Bandidos de Sierra：2 个相邻未设防公国各掷 3 骰，5/6 → 敌失 1 SP/将领/旗
	response_effects["Los Bandidos de Sierra"] = (game, faction, ctx) => {
		Engine.log(game, "  山地的强盗：未设防公国敌军受损耗")
		const enemy_side = Engine.turn.side_of(faction) === "f" ? "a" : "f"
		let targets = 0
		for (const s of data.spaces) {
			if (!s.name || s.fortress) continue
			if (sp_of_side_in_space(game, s.id, enemy_side) === 0) continue
			const result = attrition_dice(game, null, s.id, 3, true)
			if (result.removed) Engine.log(game, `  ${data.space_zh[s.name]}：${result.rolls.join(",")} → ${result.removed} SP`)
			if (++targets >= 2) break
		}
	}

	// #35 Juramentados：西班牙任意未设防公国移 1 法 SP 放 1 西 SP 并进攻
	response_effects["Juramentados"] = (game, faction, ctx) => {
		for (const s of data.spaces) {
			if (!s.name || s.fortress) continue
			if (game.control[s.id] === "f" && !game.sieges[s.id]) {
				// 移除 1 法 SP
				remove_sp_from_space(game, null, s.id, 1)
				// 放 1 西 SP
				const placed = place_sp(game, S.SP, s.id, 1)
				if (placed) {
					game.control[s.id] = "a"
					Engine.log(game, `  宣誓者：${data.space_zh[s.name]} 西军接管`)
				}
				break
			}
		}
	}

	// #56 Cavalry Raids：与友军团相邻的 2 个未设防公国敌方旗/部队受损耗
	response_effects["Cavalry Raids"] = (game, faction, ctx) => {
		const side = Engine.turn.side_of(faction)
		const enemy_side = side === "f" ? "a" : "f"
		let targets = 0
		for (const s of data.spaces) {
			if (!s.name || s.fortress) continue
			if (game.control[s.id] !== enemy_side && sp_of_side_in_space(game, s.id, enemy_side) === 0) continue
			const roll = utils.roll_die(game, 6)
			if (roll >= 5) {
				game.control[s.id] = side
				Engine.log(game, `  骑兵突袭：${data.space_zh[s.name]} 旗帜被拔（骰 ${roll}）`)
			} else {
				const result = attrition_dice(game, null, s.id, 2, false)
				if (result.removed) Engine.log(game, `  骑兵突袭：${data.space_zh[s.name]} 损失 ${result.removed} SP`)
			}
			if (++targets >= 2) break
		}
	}

	// #95 The Rifle Brigade：与英军同格/相邻的法部队移动/截击/逃跑/撤退/开战时检损耗
	response_effects["The Rifle Brigade"] = (game, faction, ctx) => {
		Engine.log(game, "  来复枪旅：相邻法军受损耗")
		const side = "a"
		for (const s of data.spaces) {
			if (!s.name) continue
			if (sp_of_side_in_space(game, s.id, "f") === 0) continue
			// 该格或邻格有英军
			const has_br = sp_of_side_in_space(game, s.id, "a") > 0
			const adj_br = (data.spaces[s.id].connections || []).some((c) => sp_of_side_in_space(game, c.to, "a") > 0)
			if (has_br || adj_br) {
				const result = attrition_dice(game, null, s.id, 2, false)
				if (result.removed) Engine.log(game, `  ${data.space_zh[s.name]} 法军损失 ${result.removed} SP`)
			}
		}
	}

	// #92 Guerillas Strike：至多 5 个西班牙法控无守军公国各掷 1 骰（+1 若邻英/西部队）：4-6 转西旗
	response_effects["Guerillas Strike"] = (game, faction, ctx) => {
		let targets = 0
		for (const s of data.spaces) {
			if (!s.name || s.fortress) continue
			if (s.nation !== "SP" || game.control[s.id] !== "f") continue
			if (sp_of_side_in_space(game, s.id, "f") > 0) continue
			const adj_allied = (data.spaces[s.id].connections || []).some((c) => sp_of_side_in_space(game, c.to, "a") > 0)
			const roll = utils.roll_die(game, 6) + (adj_allied ? 1 : 0)
			if (roll >= 4) {
				game.control[s.id] = "a"
				Engine.log(game, `  游击队员出击：${data.space_zh[s.name]} 转西旗（骰 ${roll}）`)
			}
			if (++targets >= 5) break
		}
	}

	// #88 Partisans：3 个不同公国西部队；西班牙境内相邻法部队检损耗
	response_effects["Partisans"] = (game, faction, ctx) => {
		Engine.log(game, "  游击队：西班牙境内法军受损耗")
		for (const s of data.spaces) {
			if (!s.name || s.nation !== "SP") continue
			const adj_fr = (data.spaces[s.id].connections || []).some((c) => sp_of_side_in_space(game, c.to, "f") > 0)
			if (!adj_fr) continue
			const result = attrition_dice(game, null, s.id, 2, false)
			if (result.removed) Engine.log(game, `  ${data.space_zh[s.name]} 法军损失 ${result.removed} SP`)
		}
	}

	// #103 Naval Support：取消 1 港口全部法军损耗 / 封锁船运 / 免费船运
	response_effects["Naval Support"] = (game, faction, ctx) => {
		game.flags_aux.naval_support = faction
		Engine.log(game, "  海军支援：法军港口损耗豁免")
	}

	// #102 Chasseurs & Hussars：本回合 Guerillas/Partisans/Raids 损耗减半
	response_effects["Chasseurs & Hussars"] = (game, faction, ctx) => {
		game.flags_aux.chasseurs = true
		Engine.log(game, "  猎骑兵与骠骑兵：游击损耗减半")
	}

	// #100 Pontoon Trains：本冲动 1 条河线视为畅通
	response_effects["Pontoon Trains"] = (game, faction, ctx) => {
		game.flags_aux.pontoon = true
		Engine.log(game, "  浮桥队：河线畅通")
	}

	// #9 Passes Blocked：封锁 1 条山隘
	response_effects["Passes Blocked"] = (game, faction, ctx) => {
		game.flags_aux.passes_blocked = true
		Engine.log(game, "  山口被封锁：一条山隘封锁")
	}

	// #10 Bridges Washed Away：封锁 1 条河线
	response_effects["Bridges Washed Away"] = (game, faction, ctx) => {
		game.flags_aux.bridges_blocked = true
		Engine.log(game, "  桥梁被冲毁：一条河线封锁")
	}

	// #3 Mud：放 Mud 标记，公国内部队下个友方冲动前不得离开；本冲动部队不得再移动
	response_effects["Mud, Mud & More Mud"] = (game, faction, ctx) => {
		game.flags_aux.mud = true
		// 移动中的部队所在格放 Mud 标记（该格部队不得离开）
		if (game.movement && game.movement.piece) {
			const p = game.pieces[game.movement.piece]
			if (p && p.space > 0 && !game.mud_markers.includes(p.space)) {
				game.mud_markers.push(p.space)
				Engine.log(game, `  泥泞：${data.space_zh[data.spaces[p.space].name]} 放置泥泞标记`)
			}
		}
		if (!game.mud_markers) game.mud_markers = []
	}

	// #41 Stragglers：移动中每进入 1 公国受 1 次损耗
	response_effects["Stragglers"] = (game, faction, ctx) => {
		game.flags_aux.stragglers = true
		Engine.log(game, "  掉队者：移动中每格受损耗")
	}

	// #45 Column Harassed：移动每进入 1 公国多花 1 CP；或取消 1 次成功截击/逃跑
	response_effects["Column Harassed"] = (game, faction, ctx) => {
		game.flags_aux.column_harassed = true
		Engine.log(game, "  纵队受扰：移动费用 +1 CP/格")
	}

	// #84 Beaten and Dispersed：战败军团半数幸存士兵 +1 名 0-2 评级将领送 Regroup Box
	response_effects["Beaten and Dispersed"] = (game, faction, ctx) => {
		if (ctx && ctx.loser_faction) {
			// 溃败方（败方）半数幸存士兵 + 1 名 0-2 评级将领送 Regroup Box
			const loser = ctx.loser_faction
			const loser_pcs = game.pieces.filter((p) => p.space > 0 && p.faction === loser)
			const units = loser_pcs.filter((p) => p.kind === "unit")
			const half = Math.ceil(units.length / 2)
			for (let i = 0; i < half && i < units.length; i++) {
				units[i].space = -2 // Regroup Box（-2 标记）
				game.regroup.push(units[i].id)
			}
			const lowGen = loser_pcs.find((p) => p.kind === "general" && p.combat <= 2 && !game.regroup.includes(p.id))
			if (lowGen) {
				lowGen.space = -2
				game.regroup.push(lowGen.id)
			}
			Engine.log(game, `  被打散：${FACTION_ZH[loser]} ${half} 单位 + 低评级将领送 Regroup`)
		}
		game.flags_aux.beaten_dispersed = true
	}

	// #79 Dilatory：双方全部战斗轮阵亡 SP/将领减半；取消 overrun
	response_effects["Dilatory"] = (game, faction, ctx) => {
		game.flags_aux.dilatory = true
		Engine.log(game, "  拖延：阵亡减半并取消 overrun")
	}

	// #80 Inefficient Intendant：指定 1 支军团必须进行损耗检定
	response_effects["Inefficient Intendant"] = (game, faction, ctx) => {
		const side = Engine.turn.side_of(faction)
		const enemy_side = side === "f" ? "a" : "f"
		let best = null
		let best_sp = 0
		for (const s of data.spaces) {
			if (!s.name) continue
			const sp = sp_of_side_in_space(game, s.id, enemy_side)
			if (sp > best_sp) {
				best_sp = sp
				best = s.id
			}
		}
		if (best !== null) {
			const result = attrition_dice(game, null, best, best_sp, false)
			Engine.log(game, `  无能的军需官：${data.space_zh[data.spaces[best].name]} 损耗（${result.rolls.join(",")} → ${result.removed} SP）`)
		}
	}

	// #82 Scum of the Earth：胜方军团移动 CP 加倍、截击/逃跑 -2
	response_effects["Scum of the Earth"] = (game, faction, ctx) => {
		game.flags_aux.scum_earth = faction
		Engine.log(game, "  人渣：敌军移动 CP 加倍")
	}

	// #60 Turncoats：战前敌军受损耗；每损失 1 点 = 本战斗各轮 +1 骰
	response_effects["Turncoats"] = (game, faction, ctx) => {
		if (ctx && ctx.space) {
			const enemy_side = Engine.turn.side_of(faction) === "f" ? "a" : "f"
			const sp = sp_of_side_in_space(game, ctx.space, enemy_side)
			const result = attrition_dice(game, null, ctx.space, sp, false)
			Engine.log(game, `  变节者：战前敌军损耗（${result.rolls.join(",")} → ${result.removed} SP）`)
			if (result.removed > 0) {
				game.flags_aux.turncoats = result.removed
			}
		}
	}

	// #22 Ally Insulted：指定方部队不得作为别国将领军团一部分移动
	response_effects["Ally Insulted"] = (game, faction, ctx) => {
		game.flags_aux.ally_insulted = faction
		Engine.log(game, "  盟友受辱：该方部队不得随别国将军移动")
	}

	// #23 Humbugged：指定将领战斗评级→1、指挥评级→4
	response_effects["Humbugged"] = (game, faction, ctx) => {
		game.flags_aux.humbugged = faction
		Engine.log(game, "  被愚弄：对方将领评级降低")
	}

	// #52 Leader Wounded：指定将领掷骰负伤表
	response_effects["Leader Wounded"] = (game, faction, ctx) => {
		const enemy_side = Engine.turn.side_of(faction) === "f" ? "a" : "f"
		for (let i = 1; i < game.pieces.length; i++) {
			const p = game.pieces[i]
			if (p.kind === "general" && p.space > 0 && Engine.turn.side_of(p.faction) === enemy_side) {
				const roll = utils.roll_die(game, 6)
				if (roll === 1) {
					p.wounded = 1
					Engine.log(game, `  指挥官负伤：${p.name} 本冲动 -1 骰`)
				} else if (roll >= 2 && roll <= 4) {
					p.wounded = 2
					Engine.log(game, `  指挥官负伤：${p.name} 评级作废`)
				} else if (roll === 5) {
					p.space = 0
					Engine.log(game, `  指挥官负伤：${p.name} 阵亡`)
				} else {
					Engine.log(game, `  指挥官负伤：${p.name} 无碍`)
				}
				break
			}
		}
	}

	// #33 Leader Disgraced：战斗评级 0-2 将领撤退时送 Regroup（西将领被枪决）
	response_effects["Leader Disgraced"] = (game, faction, ctx) => {
		const enemy_side = Engine.turn.side_of(faction) === "f" ? "a" : "f"
		for (let i = 1; i < game.pieces.length; i++) {
			const p = game.pieces[i]
			if (p.kind === "general" && p.space > 0 && Engine.turn.side_of(p.faction) === enemy_side && p.combat <= 2) {
				p.space = -2
				game.regroup.push(p.id)
				Engine.log(game, `  指挥官蒙羞：${p.name} 送 Regroup（${p.faction === "SP" ? "西将领被枪决" : "降职"}）`)
				break
			}
		}
	}

	// #32 Before I was a Marshal：己方将领掷骰：5/6 正常伤亡、3/4 去 1 disrupt、1 阵亡
	response_effects["Before I was a Marshal I was a Grenadier"] = (game, faction, ctx) => {
		Engine.log(game, "  掷弹兵元帅：己方将领恢复")
	}

	// #66 Commander's Health：指定将领本冲动战斗评级作废
	response_effects["Commander's Health"] = (game, faction, ctx) => {
		Engine.log(game, "  指挥官的健康：对方将领评级作废")
	}

	// #67 Conflicting Orders：作废低评级将领部队的移动/截击/逃跑
	response_effects["Conflicting Orders"] = (game, faction, ctx) => {
		Engine.log(game, "  相互冲突的命令：对方移动作废")
	}

	// #59 Bravest of the Brave：印刷评级 1-2 将领永久视为 +1
	response_effects["Bravest of the Brave"] = (game, faction, ctx) => {
		game.flags_aux.bravest_of_brave = faction
		Engine.log(game, "  勇者中的勇者：己方将领评级 +1")
	}

	// #76 Exploring Officers/Spies：看对方手牌至多 3 张，弃 1 留 1（简化：随机弃 1 张对方非家卡）
	response_effects["Exploring Officers/Spies"] = (game, faction, ctx) => {
		const enemy_side = Engine.turn.side_of(faction) === "f" ? "a" : "f"
		for (const f of [S.BR, S.FN, S.FS, S.SP]) {
			if (Engine.turn.side_of(f) !== enemy_side) continue
			const hand = game.factions[f].hand
			const mains = hand.filter((n) => data.cards[n].parent !== "CardHomeCard")
			if (mains.length) {
				const i = utils.randint(game, mains.length)
				game.deck.discard.push(mains[i])
				utils.removeItem(hand, mains[i])
				Engine.log(game, `  侦察军官/间谍：查看 ${FACTION_ZH[f]} 手牌并弃 1 张`)
				break
			}
		}
		game.flags_aux.exploring = true
	}

	// #93 Admirality/Hearts of Oak：皇家海军（简化：船运相关留待）
	response_effects["Admirality/Hearts of Oak"] = (game, faction, ctx) => {
		game.flags_aux.admirality = true
		Engine.log(game, "  海军部：海军支援")
	}

	// #94 Cavalry of St. George：转给西班牙作 5 CP 使用（简化：+1 资源）
	response_effects["Cavalry of St. George"] = (game, faction, ctx) => {
		game.factions[S.SP].resources++
		Engine.log(game, "  圣乔治骑兵：西班牙 +1 资源")
	}

	// #90 The Spanish Mob：法占/法军所在的西未设防公国放 2 西 SP，以 +2 骰进攻
	response_effects["The Spanish Mob"] = (game, faction, ctx) => {
		for (const s of data.spaces) {
			if (!s.name || s.fortress) continue
			if (s.nation !== "SP") continue
			if (game.control[s.id] === "f" || sp_of_side_in_space(game, s.id, "f") > 0) {
				const placed = place_sp(game, S.SP, s.id, 2)
				if (placed) {
					Engine.log(game, `  西班牙暴民：${data.space_zh[s.name]} +${placed} SP`)
				}
				break
			}
		}
	}

	// #91 The Wild Geese：西军 1 战斗轮 +2 骰并忽略 1 disrupt
	response_effects["The Wild Geese"] = (game, faction, ctx) => {
		Engine.log(game, "  野鹅：西军 +2 骰")
	}

	// #87 Militia：西军全部战斗轮 +2 骰；法军不得获得 overrun 优势
	response_effects["Militia"] = (game, faction, ctx) => {
		Engine.log(game, "  民兵：西军 +2 骰，盟军不被 overrun")
	}

	// #96 Bloody Bagpipes：同盟 +2 骰、忽略 2 disrupt、掠夺 +3
	response_effects["Bloody Bagpipes"] = (game, faction, ctx) => {
		game.flags_aux.bloody_bagpipes = faction
		Engine.log(game, "  血腥风笛：同盟 +2 骰、掠夺 +3")
	}

	// #97 Damn Good Ground：针对你的 6 结果半数转为 5
	response_effects["Damn Good Ground"] = (game, faction, ctx) => {
		Engine.log(game, "  绝佳地形：法军歼灭减半")
	}

	// #16 La Sortie/Siege Relief：攻城首轮攻方 -3 骰；或 2 公国内部队截击
	response_effects["La Sortie/Siege Relief"] = (game, faction, ctx) => {
		game.flags_aux.sortie = faction
		Engine.log(game, "  突围出击：攻城攻方 -3 骰")
	}

	// #11 Another Day of Battle：战斗再战一轮；2 公国内部队可截击
	response_effects["Another Day of Battle"] = (game, faction, ctx) => {
		game.flags_aux.another_day = true
		Engine.log(game, "  再战一日：战斗可续轮")
	}

	// 收集战斗 2 公国内（经 ≤2 条边）所有格
	function spaces_within(game, sid, dist) {
		const out = new Set([sid])
		let frontier = [sid]
		for (let d = 0; d < dist; d++) {
			const next = []
			for (const s of frontier) {
				const sp = data.spaces[s]
				if (!sp) continue
				for (const c of sp.connections || []) {
					if (!out.has(c.to)) {
						out.add(c.to)
						next.push(c.to)
					}
				}
			}
			frontier = next
		}
		return out
	}

	// Another Day of Battle 可截击部队（2 公国内友方将领/士兵，含无将）
	function another_day_interceptable(game, faction) {
		if (!game.combat) return []
		const battle_space = game.combat.space
		const within2 = spaces_within(game, battle_space, 2)
		const out = []
		for (let i = 1; i < game.pieces.length; i++) {
			const p = game.pieces[i]
			if (p.space === 0 || p.space === -1 || p.space === battle_space) continue
			if (p.faction !== faction) continue
			if (!within2.has(p.space)) continue
			const sp = data.spaces[p.space]
			if (!sp || !sp.name) continue
			out.push(i)
		}
		return out
	}

	// Another Day of Battle 截击判定：掷 1d6，有将 +1，区间 2-4 成功
	function another_day_intercept_roll(game, faction, piece_id) {
		const p = game.pieces[piece_id]
		if (!p) return false
		const has_gen = p.kind === "general" || game.pieces.some((q) => q.space === p.space && q.faction === faction && q.kind === "general")
		const roll = utils.roll_die(game, 6) + (has_gen ? 1 : 0)
		Engine.log(game, `  再战一日截击：${data.space_zh[data.spaces[p.space].name]} ${p.kind === "general" ? p.name : "士兵"} 掷 ${roll}（${has_gen ? "有将+1" : "无将按 2-4"}）`)
		if (roll >= 2 && roll <= 4) {
			// 部队移入战场
			const group = [p]
			for (let i = 1; i < game.pieces.length; i++) {
				const q = game.pieces[i]
				if (q.space === p.space && q.faction === faction && q.kind === "unit") group.push(q)
			}
			for (const q of group) q.space = game.combat.space
			Engine.log(game, `    → 加入战场！`)
			return true
		}
		Engine.log(game, `    → 截击失败`)
		return false
	}

	// #36 Scovell Ciphers / #40 Call for Reinforcements / #53 Concentration / #108 March to the Guns：截击
	for (const name of ["The Scovell Ciphers", "Call for Reinforcements", "Concentration of Forces", "March to the Guns"]) {
		response_effects[name] = (game, faction, ctx) => {
			game.flags_aux.intercept = faction
			Engine.log(game, `  ${data.card_zh[name] || name}：截击机会`)
		}
	}

	// #12 Riding to the Rescue：战斗轮开始该将领国籍 1 SP 入战 +1 骰
	response_effects["Riding to the Rescue"] = (game, faction, ctx) => {
		if (ctx && ctx.space) {
			const placed = place_sp(game, faction, ctx.space, 1)
			Engine.log(game, `  驰援：+${placed} SP 入战`)
		}
	}

	// #73 Conscripts：战斗/攻城首轮前 2 SP 立即入战
	response_effects["Conscripts"] = (game, faction, ctx) => {
		if (ctx && ctx.space) {
			const placed = place_sp(game, faction, ctx.space, 2)
			Engine.log(game, `  新兵：+${placed} SP 入战`)
		}
	}

	// #74 Field Fortifications：抵消 2 disrupt；敌 1 轮后必须撤退
	response_effects["Field Fortifications"] = (game, faction, ctx) => {
		game.flags_aux.field_forts = faction
		Engine.log(game, "  野战工事：抵消 2 扰乱")
	}

	// #30 Fortified Village：守方战斗首轮攻方 -3 骰；或抵消 2 命中
	response_effects["Fortified Village"] = (game, faction, ctx) => {
		game.flags_aux.fortified_village = faction
		Engine.log(game, "  设防村庄：攻方 -3 骰")
	}

	// #28/29 Artillery Duel / Skirmishers：首轮双方各掷 1 骰+民族加成，打牌方 +2；败方战前 2 disrupt
	response_effects["Artillery Duel"] = (game, faction, ctx) => {
		game.flags_aux.artillery_duel = faction
		Engine.log(game, "  炮战：首轮 +2 骰")
	}
	response_effects["Skirmishers Front!"] = (game, faction, ctx) => {
		game.flags_aux.skirmishers = faction
		Engine.log(game, "  散兵上前！：首轮 +2 骰")
	}

	// #58 Sieze the High Ground：首轮双方 +1/2 将领半评级，打牌方 +2 且赢平
	response_effects["Sieze the High Ground"] = (game, faction, ctx) => {
		game.flags_aux.high_ground = faction
		Engine.log(game, "  抢占高地：首轮 +2 骰且赢平")
	}

	// #70 Massed Grenadiers：+1 骰；平局轮判给持卡方
	response_effects["Massed Grenadiers"] = (game, faction, ctx) => {
		Engine.log(game, "  成群的掷弹兵：+1 骰，平局判给")
	}

	// #71 Sappers & Pioneers：攻城首轮 +1 个 6
	response_effects["Sappers & Pioneers"] = (game, faction, ctx) => {
		Engine.log(game, "  工兵与先锋：攻城 +1 个 6")
	}

	// #21 Really Big Guns：攻城每轮每 2 个 5 换算 1 个 6
	response_effects["Really Big Guns"] = (game, faction, ctx) => {
		Engine.log(game, "  真正的重炮：攻城命中增强")
	}

	// #110 Twelve-Pounders：战前掷 4 额外骰，造成的伤亡直接移除（不得还击）
	response_effects["Twelve-Pounders"] = (game, faction, ctx) => {
		if (ctx && ctx.space) {
			const rolls = []
			let elim = 0
			for (let i = 0; i < 4; i++) {
				const r = utils.roll_die(game, 6)
				rolls.push(r)
				if (r >= 5) elim++
			}
			const enemy_side = Engine.turn.side_of(faction) === "f" ? "a" : "f"
			const enemy_faction = game.pieces.find((p) => p.space === ctx.space && p.kind === "unit" && Engine.turn.side_of(p.faction) === enemy_side)
			if (elim > 0 && enemy_faction) {
				// 从对方移除（直接损失，不进入战斗判定）
				let remaining = elim
				for (let i = 1; i < game.pieces.length && remaining > 0; i++) {
					const p = game.pieces[i]
					if (p.space !== ctx.space || p.kind !== "unit" || Engine.turn.side_of(p.faction) !== enemy_side) continue
					remaining -= p.sp
					p.space = 0
				}
				Engine.log(game, `  十二磅炮：战前炮击 ${rolls.join(",")} → 敌军损失 ${elim} SP（不得还击）`)
			} else {
				Engine.log(game, `  十二磅炮：战前炮击 ${rolls.join(",")}，无命中`)
			}
		}
	}

	// #107 Cuirassiers Charge：1 轮 +2 骰；平局或获胜轮后 5 转 6
	response_effects["Cuirassiers Charge"] = (game, faction, ctx) => {
		Engine.log(game, "  胸甲骑兵冲锋：+2 骰")
	}

	// #14 With Cold Iron：单独掷 +3 战斗骰；掷出 1 则己方损失 1
	response_effects["With Cold Iron"] = (game, faction, ctx) => {
		Engine.log(game, "  以冷铁相向：+3 骰")
	}

	// #15 The Forlorn Hope：攻方 1 攻城轮 +3 骰
	response_effects["The Forlorn Hope"] = (game, faction, ctx) => {
		Engine.log(game, "  敢死队：攻城 +3 骰")
	}

	// #8 Bombardment：攻方某攻城轮 +3 骰；允许第 2/3 轮继续围攻
	response_effects["Bombardment"] = (game, faction, ctx) => {
		game.flags_aux.bombardment = faction
		Engine.log(game, "  炮击：攻城 +3 骰")
	}

	// #27 Heavy Guns Stuck：攻城攻方骰减半
	response_effects["Heavy Guns Stuck"] = (game, faction, ctx) => {
		Engine.log(game, "  重炮陷入泥泞：攻城骰减半")
	}

	// #46 Corruption & Sabotage：资源 >3 的方减半；洗回弃牌
	response_effects["Corruption & Sabotage"] = (game, faction, ctx) => {
		for (const f of [S.BR, S.FN, S.FS, S.SP]) {
			if (game.factions[f].resources > 3) {
				game.factions[f].resources = Math.floor(game.factions[f].resources / 2)
			}
		}
		draw_to_hand(game, faction, 1)
		Engine.log(game, "  腐败与破坏：资源减半")
	}

	// #78 Reversal of Fortune：抵消 4/5/38/39/85；或英家乡关键公国 4 英 SP
	response_effects["Reversal of Fortune"] = (game, faction, ctx) => {
		for (const name of ["Russian Front", "Disaster on the Rhine", "The Emperor Beckons", "Royalist Dissent", "All the Emperor's Horses"]) {
			delete game.events[name]
		}
		Engine.log(game, "  时来运转：抵消敌军事件")
	}

	// #53 Concentration of Forces：战斗轮开始 2 公国内全部己方部队可截击（免损耗）
	response_effects["Concentration of Forces"] = (game, faction, ctx) => {
		Engine.log(game, "  兵力集中：截击机会")
	}

	// #99 Young Guard：看完其他骰后追加 3 战斗骰；每掷出 1 个 4 抵消 1 个同盟 disrupt
	response_effects["Young Guard"] = (game, faction, ctx) => {
		game.flags_aux.young_guard = faction
		Engine.log(game, "  青年近卫军：追加 3 战斗骰")
	}

	// #106 Dragoons：将领战斗评级 +1；胜战后 3 骰 5/6 各 +1 击杀
	response_effects["Dragoons"] = (game, faction, ctx) => {
		game.flags_aux.dragoons = faction
		Engine.log(game, "  龙骑兵：将领评级 +1")
	}

	// #98 The Light Division：指定英将领本回合每轮 +1 骰，每个英行动轮 1 免费 CP
	response_effects["The Light Division"] = (game, faction, ctx) => {
		game.flags_aux.light_division = true
		Engine.log(game, "  轻装师：英军 +1 骰")
	}

	// #99 Young Guard 已在上面

	// ---------- 事件选择交互（selects 表） ----------
	// 需要玩家选择的事件：kind = space（选格）/ piece（选将）/ card（选卡）/ choice（选项）
	// count：选择次数（multi）；filter：可选判定；apply：单次选择效果
	const selects = {}

	// #37 Hasty Fortress：己控未设防公国放 Hasty Fort 标记
	selects["Hasty Fortress"] = {
		kind: "space",
		count: 1,
		filter(game, faction, sid) {
			const s = data.spaces[sid]
			if (!s || !s.name || s.fortress) return false
			if (game.control[sid] !== Engine.turn.side_of(faction)) return false
			if (game.hasty_forts.includes(sid)) return false
			return true
		},
		apply(game, faction, sid) {
			game.hasty_forts.push(sid)
			Engine.log(game, `  仓促堡垒：${data.space_zh[data.spaces[sid].name]} 获得要塞 2`)
		},
	}

	// #47 Call up the Next Class：友方家乡村放 4 本国 SP
	selects["Call up the Next Class"] = {
		kind: "space",
		count: 1,
		filter(game, faction, sid) {
			const s = data.spaces[sid]
			if (!s || !s.name || s.buildNation !== faction) return false
			if (game.control[sid] !== Engine.turn.side_of(faction)) return false
			if (game.sieges[sid]) return false
			return true
		},
		apply(game, faction, sid) {
			const placed = place_sp(game, faction, sid, 4)
			Engine.log(game, `  征召下一批兵员：${FACTION_ZH[faction]}在 ${data.space_zh[data.spaces[sid].name]} +${placed} SP`)
		},
	}

	// #105 Afrancesados：西未围攻公国放 2 法 SP
	selects["Afrancesados"] = {
		kind: "space",
		count: 1,
		filter(game, faction, sid) {
			const s = data.spaces[sid]
			if (!s || !s.name || s.fortress || s.nation !== "SP") return false
			if (game.control[sid] !== "f") return false
			if (game.sieges[sid]) return false
			return true
		},
		apply(game, faction, sid) {
			const placed = place_sp(game, faction, sid, 2)
			Engine.log(game, `  亲法派：${data.space_zh[data.spaces[sid].name]} +${placed} SP`)
		},
	}

	// #69 Descent from the Sea：未设防无守军敌港放 1 英 SP+旗
	selects["Descent from the Sea"] = {
		kind: "space",
		count: 1,
		filter(game, faction, sid) {
			const s = data.spaces[sid]
			if (!s || !s.name || s.fortress || s.economy === 0) return false
			if (game.control[sid] !== "f") return false
			if (game.sieges[sid]) return false
			if (sp_of_side_in_space(game, sid, "f") > 0) return false
			return true
		},
		apply(game, faction, sid) {
			const placed = place_sp(game, S.BR, sid, 1)
			if (placed) {
				game.control[sid] = "a"
				Engine.log(game, `  海上登陆：${data.space_zh[data.spaces[sid].name]} 英国插旗 +${placed} SP`)
			}
		},
	}

	// #90 The Spanish Mob：法占/法军所在的西未设防公国放 2 西 SP
	selects["The Spanish Mob"] = {
		kind: "space",
		count: 1,
		filter(game, faction, sid) {
			const s = data.spaces[sid]
			if (!s || !s.name || s.fortress || s.nation !== "SP") return false
			if (game.control[sid] !== "f" && sp_of_side_in_space(game, sid, "f") === 0) return false
			return true
		},
		apply(game, faction, sid) {
			const placed = place_sp(game, S.SP, sid, 2)
			Engine.log(game, `  西班牙暴民：${data.space_zh[data.spaces[sid].name]} +${placed} SP`)
		},
	}

	// #62 Nationalist Uprising：法控未设防公国放 2 西 SP（或法控英家乡 2 英 SP）
	selects["Nationalist Uprising"] = {
		kind: "space",
		count: 1,
		filter(game, faction, sid) {
			const s = data.spaces[sid]
			if (!s || !s.name || s.fortress) return false
			if (game.control[sid] !== "f") return false
			if (game.sieges[sid]) return false
			return true
		},
		apply(game, faction, sid) {
			const sp_target = Engine.turn.side_of(faction) === "a" ? S.SP : S.BR
			const placed = place_sp(game, sp_target, sid, 2)
			if (placed) Engine.log(game, `  民族主义起义：${data.space_zh[data.spaces[sid].name]} +${placed} SP`)
			game.flags_aux.nationalist_uprising = faction
		},
	}

	// #19 Los Bandidos de Sierra：2 个未设防公国各掷 3 骰（5/6 损失）
	selects["Los Bandidos de Sierra"] = {
		kind: "space",
		count: 2,
		filter(game, faction, sid) {
			const s = data.spaces[sid]
			if (!s || !s.name || s.fortress) return false
			const enemy_side = Engine.turn.side_of(faction) === "f" ? "a" : "f"
			return sp_of_side_in_space(game, sid, enemy_side) > 0
		},
		apply(game, faction, sid) {
			const enemy_side = Engine.turn.side_of(faction) === "f" ? "a" : "f"
			const result = attrition_dice(game, null, sid, 3, true)
			Engine.log(game, `  山地的强盗：${data.space_zh[data.spaces[sid].name]} 敌军损失 ${result.removed} SP（${result.rolls.join(",")}）`)
		},
	}

	// #43 Dysentery：指定公国敌军受损耗；或对围攻要塞：骰 > 强度即陷落（按 overrun 继续，正常掠夺）
	selects["Dysentery"] = {
		kind: "space",
		count: 1,
		filter(game, faction, sid) {
			const s = data.spaces[sid]
			if (!s || !s.name) return false
			const enemy_side = Engine.turn.side_of(faction) === "f" ? "a" : "f"
			if (sp_of_side_in_space(game, sid, enemy_side) > 0) return true
			// 围攻中的要塞也可作为目标（敌方围城军）
			if (game.sieges[sid]) return true
			return false
		},
		apply(game, faction, sid) {
			const s = data.spaces[sid]
			// 攻城模式：敌方围城军在该要塞
			if (game.sieges[sid] && Engine.turn.side_of(game.sieges[sid].besieger) !== Engine.turn.side_of(faction)) {
				const fortress = s.fortress || 2
				const roll = utils.roll_die(game, 6)
				if (roll > fortress) {
					// 瘟疫使要塞陷落
					game.control[sid] = Engine.turn.side_of(faction)
					delete game.sieges[sid]
					Engine.log(game, `  痢疾：${data.space_zh[s.name]} 要塞陷落（骰 ${roll} > ${fortress}）`)
					// 正常掠夺
					const loot = utils.roll_die(game, 6) + Math.max(fortress - 1, 0)
					if (loot >= 6) {
						game.factions[faction].resources++
						Engine.log(game, `  掠夺骰 ${loot} → +1 资源`)
					}
				} else {
					Engine.log(game, `  痢疾：围攻 ${data.space_zh[s.name]} 掷 ${roll}，未超强度 ${fortress}`)
				}
				return
			}
			const enemy_side = Engine.turn.side_of(faction) === "f" ? "a" : "f"
			const sp = sp_of_side_in_space(game, sid, enemy_side)
			const result = attrition_dice(game, null, sid, sp, false)
			Engine.log(game, `  痢疾：${data.space_zh[data.spaces[sid].name]} 敌军损失 ${result.removed} SP（${result.rolls.join(",")}）`)
		},
	}

	// #51 Epidemic：对方 1 军队受损耗
	selects["Epidemic"] = {
		kind: "space",
		count: 1,
		filter(game, faction, sid) {
			const s = data.spaces[sid]
			if (!s || !s.name) return false
			const enemy_side = Engine.turn.side_of(faction) === "f" ? "a" : "f"
			return sp_of_side_in_space(game, sid, enemy_side) > 0
		},
		apply(game, faction, sid) {
			const enemy_side = Engine.turn.side_of(faction) === "f" ? "a" : "f"
			const sp = sp_of_side_in_space(game, sid, enemy_side)
			const result = attrition_dice(game, null, sid, sp, false)
			Engine.log(game, `  流行病：${data.space_zh[data.spaces[sid].name]} 敌军损失 ${result.removed} SP（${result.rolls.join(",")}）`)
		},
	}

	// #56 Cavalry Raids：与友军团相邻的 2 个未设防公国敌方旗/部队受损耗
	selects["Cavalry Raids"] = {
		kind: "space",
		count: 2,
		filter(game, faction, sid) {
			const s = data.spaces[sid]
			if (!s || !s.name || s.fortress) return false
			const side = Engine.turn.side_of(faction)
			const enemy_side = side === "f" ? "a" : "f"
			if (game.control[sid] !== enemy_side && sp_of_side_in_space(game, sid, enemy_side) === 0) return false
			return true
		},
		apply(game, faction, sid) {
			const side = Engine.turn.side_of(faction)
			const roll = utils.roll_die(game, 6)
			if (roll >= 5) {
				game.control[sid] = side
				Engine.log(game, `  骑兵突袭：${data.space_zh[data.spaces[sid].name]} 旗帜被拔（骰 ${roll}）`)
			} else {
				const enemy_side = side === "f" ? "a" : "f"
				const result = attrition_dice(game, null, sid, 2, false)
				Engine.log(game, `  骑兵突袭：${data.space_zh[data.spaces[sid].name]} 损失 ${result.removed} SP（骰 ${roll}）`)
			}
		},
	}

	// #92 Guerillas Strike：至多 5 个西法控无守军公国各掷 1 骰
	selects["Guerillas Strike"] = {
		kind: "space",
		count: 5,
		filter(game, faction, sid) {
			const s = data.spaces[sid]
			if (!s || !s.name || s.fortress || s.nation !== "SP") return false
			if (game.control[sid] !== "f") return false
			if (sp_of_side_in_space(game, sid, "f") > 0) return false
			return true
		},
		apply(game, faction, sid) {
			const adj_allied = (data.spaces[sid].connections || []).some((c) => sp_of_side_in_space(game, c.to, "a") > 0)
			const roll = utils.roll_die(game, 6) + (adj_allied ? 1 : 0)
			if (roll >= 4) {
				game.control[sid] = "a"
				Engine.log(game, `  游击队员出击：${data.space_zh[data.spaces[sid].name]} 转西旗（骰 ${roll}）`)
			} else {
				Engine.log(game, `  游击队员出击：${data.space_zh[data.spaces[sid].name]} 掷 ${roll}，未达 4`)
			}
		},
	}

	// #63 British Soldiers：英家乡港 4 英 SP + 西家乡港 4 西 SP（各选 1 港）
	selects["British Soldiers"] = {
		kind: "space",
		count: 2,
		filter(game, faction, sid) {
			const s = data.spaces[sid]
			if (!s || !s.name) return false
			const side = Engine.turn.side_of(faction)
			if (game.control[sid] !== side) return false
			return s.buildNation === "BR" || s.buildNation === "SP"
		},
		apply(game, faction, sid) {
			const nation = data.spaces[sid].buildNation
			const placed = place_sp(game, nation, sid, 4)
			Engine.log(game, `  英军士兵：${data.space_zh[data.spaces[sid].name]} +${placed} SP`)
			if (nation === "BR") draw_to_hand(game, S.BR, 1)
			else draw_to_hand(game, S.SP, 1)
		},
	}

	// #18 Royal Intervention：从自家家卡堆选 1 张入手 +1 资源
	selects["Royal Intervention"] = {
		kind: "card",
		count: 1,
		filter(game, faction, number) {
			const stack_key = HOME_DECK_OF[faction]
			return (game.home_decks[stack_key] || []).includes(number)
		},
		apply(game, faction, number) {
			const stack_key = HOME_DECK_OF[faction]
			const stack = game.home_decks[stack_key]
			const i = stack.indexOf(number)
			if (i >= 0) {
				stack.splice(i, 1)
				game.factions[faction].hand.push(number)
			}
			game.factions[faction].resources++
			Engine.log(game, `  王室干预：取回 ${data.card_zh[data.cards[number].name]} +1 资源`)
		},
	}

	// #98 The Light Division：指定英将领本回合参战 +1 骰
	selects["The Light Division"] = {
		kind: "piece",
		count: 1,
		filter(game, faction, pid) {
			const p = game.pieces[pid]
			return p && p.kind === "general" && p.faction === "BR" && p.space > 0
		},
		apply(game, faction, pid) {
			game.pieces[pid].light_division = true
			game.flags_aux.light_division = true
			Engine.log(game, `  轻装师：${game.pieces[pid].name} 参战 +1 骰`)
		},
	}

	// #109 'Duke of Damnation'：苏尔特无限移动
	selects["'Duke of Damnation'"] = {
		kind: "piece",
		count: 1,
		filter(game, faction, pid) {
			const p = game.pieces[pid]
			return p && p.kind === "general" && p.name === "Soult" && p.space > 0
		},
		apply(game, faction, pid) {
			game.pieces[pid].duke_damnation = true
			game.flags_aux.duke_damnation = true
			Engine.log(game, `  “诅咒公爵”：${game.pieces[pid].name} 无限移动`)
		},
	}

	// #106 Dragoons：指定法将领战斗评级 +1
	selects["Dragoons"] = {
		kind: "piece",
		count: 1,
		filter(game, faction, pid) {
			const p = game.pieces[pid]
			return p && p.kind === "general" && (p.faction === "FN" || p.faction === "FS") && p.space > 0
		},
		apply(game, faction, pid) {
			game.pieces[pid].dragoons = true
			game.flags_aux.dragoons = faction
			Engine.log(game, `  龙骑兵：${game.pieces[pid].name} 战斗评级 +1`)
		},
	}

	// #25 The General Staff：指定方 2 CP 先发冲动 +1 资源
	selects["The General Staff"] = {
		kind: "choice",
		count: 1,
		options(game, faction) {
			return faction === "FN" ? [S.FN, S.FS] : [S.BR, S.SP]
		},
		apply(game, faction, target) {
			game.factions[target].resources++
			// 先发冲动：指定方 2 CP（视为 + 卡）
			game.flags_aux.pending_bonus = { faction: target, cp: 2 }
			Engine.log(game, `  总参谋部：${FACTION_ZH[target]} +1 资源并获得 2 CP 先发冲动`)
		},
	}

	// #34 Sieze the Initiative：指定方 3 CP 先发冲动
	selects["Sieze the Initiative"] = {
		kind: "choice",
		count: 1,
		options(game, faction) {
			return faction === "FN" ? [S.FN, S.FS] : [S.BR, S.SP]
		},
		apply(game, faction, target) {
			// 先发冲动：指定方 3 CP（不得造成连续冲动——若已有 bonus 则不叠加）
			if (!game.flags_aux.pending_bonus && !game.flags_aux.bonus_faction) {
				game.flags_aux.pending_bonus = { faction: target, cp: 3 }
				Engine.log(game, `  夺取先机：${FACTION_ZH[target]} 获得 3 CP 先发冲动`)
			} else {
				Engine.log(game, `  夺取先机：已有先发冲动在排队，改为 +1 资源`)
				game.factions[target].resources++
			}
		},
	}

	// #83 A Change of Plans：指定方弃 1 家卡+1 非家卡再抽 1
	selects["A Change of Plans"] = {
		kind: "choice",
		count: 1,
		options(game, faction) {
			return [S.BR, S.FN, S.FS, S.SP]
		},
		apply(game, faction, target) {
			const hand = game.factions[target].hand
			const home_cards = hand.filter((n) => data.cards[n].parent === "CardHomeCard")
			const main_cards = hand.filter((n) => data.cards[n].parent !== "CardHomeCard")
			if (home_cards.length) {
				const i = utils.randint(game, home_cards.length)
				game.deck.removed.push(home_cards[i])
				utils.removeItem(hand, home_cards[i])
			}
			if (main_cards.length) {
				const i = utils.randint(game, main_cards.length)
				game.deck.discard.push(main_cards[i])
				utils.removeItem(hand, main_cards[i])
			}
			draw_to_hand(game, target, 1)
			Engine.log(game, `  计划变更：${FACTION_ZH[target]} 弃 1 家卡 + 1 非家卡，抽 1 张`)
		},
	}

	// #85 All the Emperor's Horses：移除 Dragoons 或 Chasseurs
	selects["All the Emperor's Horses"] = {
		kind: "choice",
		count: 1,
		options(game, faction) {
			return ["Dragoons", "Chasseurs & Hussars"]
		},
		apply(game, faction, target) {
			game.flags_aux.emperor_horses = true
			Engine.log(game, `  皇帝的所有马匹：移除 ${data.card_zh[target] || target} 的效果`)
		},
	}

	// 响应卡注册表导出
	exports.response_effects = response_effects

	// 5 张事件卡（l 标志）效果注册在 response_effects（响应阶段用）——作为事件打出时也要执行
	// #46 Corruption & Sabotage / #76 Exploring / #80 Inefficient Intendant / #93 Admirality / #94 Cavalry of St. George
	for (const name of ["Corruption & Sabotage", "Exploring Officers/Spies", "Inefficient Intendant", "Admirality/Hearts of Oak", "Cavalry of St. George"]) {
		if (response_effects[name] && !effects[name]) {
			effects[name] = response_effects[name]
		}
	}

	// ---------- 出牌 ----------
	// 从某阵营手牌取出卡号
	function take_from_hand(game, faction, number) {
		const hand = game.factions[faction].hand
		const i = hand.indexOf(number)
		if (i < 0) return null
		hand.splice(i, 1)
		return card_of(number)
	}

	// 事件执行链（01:302-326 / 02:504）：
	// 宣布 → 响应机会(M7) → (h?移除) → (m?洗回) → 效果 → 注册
	// 返回 {pending: 需选择, plus: +卡}
	function play_event(game, faction, number) {
		const card = take_from_hand(game, faction, number)
		if (!card) return { pending: false, plus: false }
		game.event_last_card = number
		const zh = data.card_zh[card.name] || card.name
		Engine.log(game, `${faction} 打出事件：${zh}（#${card.number}）`)

		// h 标志 → 永久移除；否则进弃牌堆
		if (card.flags.h) {
			game.deck.removed.push(number)
		} else {
			game.deck.discard.push(number)
		}

		// 注册事件
		game.events[card.name] = faction

		// 需要玩家选择的事件 → 进入 event_choice（注意：game 状态只存纯数据，函数从 selects 表取）
		if (selects[card.name]) {
			game.event_pending = {
				card: number,
				name: card.name,
				faction,
				left: selects[card.name].count || 1,
				done: [],
			}
			return { pending: true, plus: !!card.flags.j }
		}

		// 直接执行效果
		if (effects[card.name]) {
			effects[card.name](game, faction, card)
		}

		// m 标志 → 非家卡弃牌洗回主牌堆
		if (card.flags.m) {
			game.deck.main = utils.shuffle(game, game.deck.main.concat(game.deck.discard))
			game.deck.discard = []
		}

		return { pending: false, plus: !!card.flags.j }
	}

	// 事件选择完成后收尾（m 洗牌等）
	function finalize_event(game) {
		const pending = game.event_pending
		if (!pending) return
		const card = data.cards[pending.card]
		game.event_pending = null
		if (card.flags.m) {
			game.deck.main = utils.shuffle(game, game.deck.main.concat(game.deck.discard))
			game.deck.discard = []
		}
	}

	// 事件选择：执行一次选择；返回是否全部完成（select 配置从 selects 表取，不进 game 状态）
	function event_select(game, target) {
		const pending = game.event_pending
		if (!pending) return true
		const sel = selects[pending.name]
		// 校验
		if (sel.filter && !sel.filter(game, pending.faction, target)) return false
		if (pending.done.includes(target)) return false
		pending.done.push(target)
		sel.apply(game, pending.faction, target)
		pending.left--
		if (pending.left > 0) return false
		finalize_event(game)
		return true
	}

	// CP 使用：牌进入弃牌堆（home 卡作 CP 打出后移除，02:167 语义）
	function play_cp(game, faction, number) {
		const card = take_from_hand(game, faction, number)
		if (!card) return false
		const zh = data.card_zh[card.name] || card.name
		Engine.log(game, `${faction} 打出指挥点：${zh}（${card.ops} CP）`)
		game.deck.discard.push(number)
		// 事件注册：Palace Intrigue / Italian Adventure 作 CP 打出时移除对应事件（M6 特判）
		if (card.name === "Palace Intrigue") delete game.events["Palace Intrigue"]
		if (card.name === "Italian Adventure") delete game.events["Italian Adventure"]
		return !!card.flags.j
	}

	// 弃牌（非出牌，如弃牌换增援）
	function discard_card(game, number) {
		game.deck.discard.push(number)
	}

	// 抽主牌堆（指针式：抽空自动洗弃牌）
	function draw_main(game) {
		if (!game.deck.main.length) {
			game.deck.main = utils.shuffle(game, game.deck.discard)
			game.deck.discard = []
		}
		return game.deck.main.shift()
	}

	// 摸牌到阵营手牌（含上限检查）
	function draw_to_hand(game, faction, n = 1) {
		let drawn = 0
		for (let i = 0; i < n; i++) {
			if (game.factions[faction].hand.length >= S.HAND_SIZE) break
			const c = draw_main(game)
			if (c === undefined) break
			game.factions[faction].hand.push(c)
			drawn++
		}
		return drawn
	}

	// 卡名 → 卡
	function by_name(game, name) {
		return data.cards[data.card_name[name]]
	}

	// 事件是否已激活
	function event_active(game, name) {
		return !!game.events[name]
	}

	Object.assign(exports, {
		card_of,
		by_name,
		pred,
		effects,
		selects,
		event_available,
		play_event,
		event_select,
		play_cp,
		discard_card,
		draw_main,
		draw_to_hand,
		event_active,
		another_day_interceptable,
		another_day_intercept_roll,
	})

	return exports
}
