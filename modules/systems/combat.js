"use strict"

/**
 * combat：战斗引擎（BattleEngine，analysis/03-战斗机制.md §2-§6 全量）
 * - 骰池：每 SP 1d6（步1/骑2/炮4）；攻 5/6 歼灭、守 6 歼灭 5 扰乱
 * - 修正：参谋/国籍加成/指挥官评级/地形(守方首轮)/战斗卡/累计损失/事件
 * - 胜负 n4 比较；溃败阈值 3（Lancers ±1）；平局续轮（Massed Grenadiers 判给）
 * - 伤亡：elim 立即移除；disrupt 累计；溃败时败方扰乱转损失
 * - 指挥官负伤表 1d6；战后归还被歼池一半；龙骑兵追击；掠夺
 * - 战斗卡/响应卡效果全量
 */

module.exports = function (Engine) {
	const { data, constants: S, utils } = Engine
	const exports = {}

	// ---------- 骰池 ----------
	// side: "att" / "def"
	function dice_pool(game, c, side) {
		// 围城：守方骰数 = 攻方强度（03:370）
		if (c.siege && side === "def") {
			return sp_of(pieces_in_space(game, c.space, c.att_faction))
		}
		let faction = side === "att" ? c.att_faction : c.def_faction
		if (!faction) {
			const att_side = Engine.turn.side_of(c.att_faction)
			for (let i = 1; i < game.pieces.length; i++) {
				const p = game.pieces[i]
				if (p.space === c.space && p.kind === "unit" && Engine.turn.side_of(p.faction) !== att_side) {
					faction = p.faction
					break
				}
			}
			if (!faction) return 0
		}
		const pcs = pieces_in_space(game, c.space, faction)
		let dice = 0
		for (const p of pcs) {
			if (p.kind === "unit") dice += p.sp
		}
		// 参谋军官（有上级的将军数）
		dice += pcs.filter((p) => p.kind === "general" && p.army).length
		// 国籍加成（03:220-223）
		dice += nationality_bonus(game, faction)
		// 指挥官评级（最高，S()：纸面 + Bravest +1 - 受伤）
		const gens = pcs.filter((p) => p.kind === "general")
		if (gens.length) {
			let best = 0
			for (const g of gens) {
				let r = g.combat
				if (game.flags_aux.bravest_of_brave && game.flags_aux.bravest_of_brave === g.name) r += 1
				if (g.wounded === 1) r -= 1
				else if (g.wounded === 2) r = 0
				if (r > best) best = r
			}
			dice += best
		}
		// 地形：守方第 1 轮（rough +1 / pass +2 / 河无浮桥 +3）
		if (side === "def" && c.round === 1 && c.edge_type) {
			if (c.edge_type === "z") dice += 1
			else if (c.edge_type === "p") dice += 2
			else if (c.edge_type === "r") dice += 3
		}
		// 事件修正
		if (!c.siege && game.flags_aux.atrocity && Engine.turn.side_of(faction) === Engine.turn.side_of(game.flags_aux.atrocity)) dice += 1
		if (!c.siege && game.flags_aux.nationalist_uprising === faction) dice += 1
		if (game.flags_aux.dragoons === faction) dice += 1
		if (Engine.cards.event_active(game, "Militia") && faction === "SP") dice += 2
		if (game.flags_aux.light_division && faction === "BR") dice += 1
		// Thunder & Lightning：双方骰减半（向上取整）
		if (Engine.cards.event_active(game, "Thunder & Lightning")) {
			dice = Math.ceil(dice / 2)
		}
		// Heavy Guns Stuck（攻城）：攻方减半（03:218）
		if (c.siege && side === "att" && game.combat.heavy_guns_stuck) {
			dice = Math.ceil(dice / 2)
		}
		// 战斗卡修正
		const played = c.battle_cards || { att: [], def: [] }
		const card_side = side === "att" ? "att" : "def"
		for (const n of played[card_side]) {
			dice += battle_card_dice(game, c, data.cards[n], faction)
		}
		// Young Guard（#99）：看完其他骰后追加 3 战斗骰（法军将领在场）
		if (game.flags_aux.young_guard && faction === game.flags_aux.young_guard) {
			dice += 3
		}
		// Sieze the High Ground（#58）：对决胜者 +3 骰（本战斗轮）
		if (c.hg_bonus === faction) {
			dice += 3
		}
		// 累计损失减骰
		const cum = side === "att" ? c.cum_att_loss : c.cum_def_loss
		dice -= cum
		return Math.max(0, dice)
	}

	// 国籍加成（03:220-223）
	function nationality_bonus(game, faction) {
		const side = Engine.turn.side_of(faction)
		if (side === "a") {
			// 英国 KEY+资源 >= 西班牙 KEY+资源 → +1（British 占优），否则 0
			const br = Engine.map.keys_controlled_by_faction(game, "BR") + game.factions.BR.resources
			const sp = Engine.map.keys_controlled_by_faction(game, "SP") + game.factions.SP.resources
			return br >= sp ? 1 : 0
		}
		// 法军：法国 KEY 数 >= 8（24 KEY 的 1/3）→ +1（近似 France.i() 牌堆状态值）
		// Emperor Beckons（#38）：青年近卫军移除后民族加成永久降为 +1
		if (game.flags_aux.young_guard_removed) return 1
		const fr_keys = Engine.map.keys_controlled(game, "f")
		return fr_keys >= 8 ? 1 : 0
	}

	function pieces_in_space(game, sid, faction) {
		const out = []
		for (let i = 1; i < game.pieces.length; i++) {
			const p = game.pieces[i]
			if (p.space === sid && p.faction === faction) out.push(p)
		}
		return out
	}

	function sp_of(pieces) {
		return pieces.reduce((a, p) => a + (p.kind === "unit" ? p.sp : 0), 0)
	}

	// ---------- 掷骰 ----------
	function roll_dice(game, n, five_is_elim) {
		const rolls = []
		let elim = 0
		let disrupt = 0
		for (let i = 0; i < n; i++) {
			const r = utils.roll_die(game, 6)
			rolls.push(r)
			if (r === 6) elim++
			else if (r === 5 && five_is_elim) elim++
			else if (r === 5) disrupt++
		}
		return { rolls, elim, disrupt }
	}

	// ---------- 战斗 ----------
	function start_battle(game, space, att_faction, def_faction, edge_type) {
		game.combat = {
			space,
			att_faction,
			def_faction,
			edge_type,
			round: 0,
			cum_att_loss: 0, // 攻方累计承受（SP）
			cum_def_loss: 0,
			cum_att_disrupt: 0, // 攻方累计扰乱数
			cum_def_disrupt: 0,
			round_att_elim: 0,
			round_def_elim: 0,
			round_def_disrupt: 0,
			elim_pool: {}, // 被歼池 {阵营: [pieceId]}
			winner: null,
			routed: false,
			overrun: false,
			done: false,
			battle_cards: { att: [], def: [] },
			card_phase: att_faction,
			response: null, // 响应状态 {for: faction, kind}
		}
		return game.combat
	}

	// 结算一轮；返回 {done, winner, routed, logs}
	function battle_round(game) {
		const c = game.combat
		c.round++
		const logs = []
		logs.push(`—— 战斗第 ${c.round} 轮：${data.space_zh[data.spaces[c.space].name]} ——`)

		const att_dice = dice_pool(game, c, "att")
		const def_dice = dice_pool(game, c, "def")
		logs.push(`攻方骰 ${att_dice} / 守方骰 ${def_dice}`)
		// High Ground +3 骰仅本战斗轮（Java：轮末 this.i=null）
		delete c.hg_bonus

		const att = roll_dice(game, att_dice, true)
		const def = roll_dice(game, def_dice, false)

		// The Wild Geese（#91）：西军忽略 1 个 disrupt
		if (side_has_card(game, c, "att", "The Wild Geese") || side_has_card(game, c, "def", "The Wild Geese")) {
			const wg_side = side_has_card(game, c, "att", "The Wild Geese") ? "att" : "def"
			if (wg_side === "def" && def.disrupt > 0) {
				def.disrupt--
				logs.push("野鹅：忽略 1 个扰乱")
			} else if (wg_side === "att" && att.disrupt > 0) {
				att.disrupt--
				logs.push("野鹅：忽略 1 个扰乱")
			}
		}
		// Fortified Village（#30）：守方抵消 2 个命中（elim→disrupt、disrupt→无）
		if (side_has_card(game, c, "def", "Fortified Village") && c.round === 1) {
			if (att.elim > 0) {
				const c1 = Math.min(att.elim, 2)
				att.elim -= c1
				att.disrupt += c1
				logs.push(`设防村庄：抵消 ${c1} 个歼灭（转为扰乱）`)
			}
		}
		// Young Guard（#99）：每掷出 1 个 4 抵消 1 个同盟 disrupt
		if (game.flags_aux.young_guard) {
			const yg_side = Engine.turn.side_of(game.flags_aux.young_guard)
			const fours = (yg_side === Engine.turn.side_of(c.att_faction) ? att.rolls : def.rolls).filter((r) => r === 4).length
			const ally_disrupt = yg_side === Engine.turn.side_of(c.att_faction) ? def.disrupt : att.disrupt
			if (fours > 0 && ally_disrupt > 0) {
				const cancel = Math.min(fours, ally_disrupt)
				if (yg_side === Engine.turn.side_of(c.att_faction)) def.disrupt -= cancel
				else att.disrupt -= cancel
				logs.push(`青年近卫军：掷出 ${fours} 个 4 → 抵消 ${cancel} 个同盟扰乱`)
			}
		}
		// Bloody Bagpipes（#96）：同盟忽略 2 个 disrupt
		if (game.flags_aux.bloody_bagpipes) {
			const bb_side = Engine.turn.side_of(game.flags_aux.bloody_bagpipes)
			if (Engine.turn.side_of(c.att_faction) === bb_side) {
				att.disrupt = Math.max(0, att.disrupt - 2)
				logs.push("血腥风笛：同盟忽略 2 个扰乱")
			} else {
				def.disrupt = Math.max(0, def.disrupt - 2)
				logs.push("血腥风笛：同盟忽略 2 个扰乱")
			}
		}
		// Field Fortifications（#74）：抵消 2 个 disrupt
		if (game.flags_aux.field_forts) {
			const ff_side = game.flags_aux.field_forts === c.att_faction ? "att" : "def"
			if (ff_side === "def") {
				def.disrupt = Math.max(0, def.disrupt - 2)
				logs.push("野战工事：抵消 2 个扰乱")
			} else {
				att.disrupt = Math.max(0, att.disrupt - 2)
				logs.push("野战工事：抵消 2 个扰乱")
			}
		}
		// Rally!（#48）：打出方本轮不受扰乱
		if (game.flags_aux.rally) {
			if (Engine.turn.side_of(game.flags_aux.rally) === Engine.turn.side_of(c.att_faction)) {
				att.disrupt = 0
			} else {
				def.disrupt = 0
			}
			logs.push("重整！：扰乱被取消")
			delete game.flags_aux.rally
		}

		// Damn Good Ground（英卡，对法军骰）：新增消灭约半数转回扰乱
		if (Engine.cards.event_active(game, "Damn Good Ground") && Engine.turn.side_of(c.att_faction) === "f" && !c.siege) {
			const convert = Math.floor((att.elim + 1) / 2)
			att.elim -= convert
			att.disrupt += convert
		}
		// Really Big Guns（攻城）：5 数一半追加为歼灭
		if (c.siege && (c.battle_cards.att.includes(data.card_name["Really Big Guns"]) || Engine.cards.event_active(game, "Really Big Guns"))) {
			const fives = att.rolls.filter((r) => r === 5).length
			att.elim += Math.floor(fives / 2)
		}
		// Artillery Duel（#28）/ Skirmishers Front（#29）：首轮双方各掷 1 骰+民族加成，打牌方 +2，败方战前 2 disrupt
		if (c.round === 1 && !c.siege) {
			const duel_att = side_has_card(game, c, "att", "Artillery Duel") || side_has_card(game, c, "att", "Skirmishers Front!")
			const duel_def = side_has_card(game, c, "def", "Artillery Duel") || side_has_card(game, c, "def", "Skirmishers Front!")
			if (duel_att || duel_def) {
				const duel_side = duel_att ? "att" : "def"
				const roll_a = utils.roll_die(game, 6)
				const roll_d = utils.roll_die(game, 6)
				const duel_loser = roll_a + 2 >= roll_d ? "def" : "att" // 打牌方 +2 且赢平
				logs.push(`炮战/散兵：${roll_a} vs ${roll_d}（打牌方+2）→ ${duel_loser === "def" ? "守方" : "攻方"}战前 2 disrupt`)
				if (duel_loser === "def") {
					def.disrupt += 2
					c.round_def_disrupt += 2
					c.cum_att_disrupt += 2
				} else {
					c.round_att_disrupt += 2
					c.cum_def_disrupt += 2
				}
			}
		}
		logs.push(`攻方掷出 ${att.rolls.join(",")} → ${att.elim} 消灭${att.disrupt ? " " + att.disrupt + " 扰乱" : ""}`)
		logs.push(`守方掷出 ${def.rolls.join(",")} → ${def.elim} 消灭 ${def.disrupt} 扰乱`)

		c.round_att_elim = att.elim
		c.round_def_elim = def.elim
		c.round_def_disrupt = def.disrupt
		c.round_att_disrupt = att.disrupt
		c.cum_def_loss += att.elim
		c.cum_att_loss += def.elim + def.disrupt
		c.cum_def_disrupt += def.disrupt
		c.cum_att_disrupt += att.disrupt

		// 伤亡（elim 立即移除；disrupt 记录）
		apply_round_casualties(game, c, logs)

		// Cuirassiers Charge（#107）：平局或获胜轮后掷骰，等量 5(扰乱)转 6(歼灭)施加于同盟
		if (side_has_card(game, c, "att", "Cuirassiers Charge")) {
			const cc_roll = utils.roll_die(game, 6)
			if (cc_roll >= 4 && def.disrupt > 0) {
				const conv = Math.min(def.disrupt, cc_roll - 3)
				def.disrupt -= conv
				def.elim += conv
				logs.push(`胸甲骑兵：掷 ${cc_roll} → ${conv} 个扰乱转为歼灭`)
			} else {
				logs.push(`胸甲骑兵：掷 ${cc_roll}，无转换`)
			}
		}
		// With Cold Iron（#14）/ Forlorn Hope（#15）：掷出 1 的数量 → 己方损失 1（最多 1）
		if (side_has_card(game, c, "att", "With Cold Iron") || side_has_card(game, c, "att", "The Forlorn Hope")) {
			const ones = att.rolls.filter((r) => r === 1).length
			if (ones > 0) {
				remove_sp(game, c.att_faction, c.space, 1, c)
				logs.push(`冷铁/敢死队：掷出 1 → 己方损失 1 SP`)
			}
		}

		// Field Fortifications：敌 1 轮后必须撤退（攻方，除非守方被溃/被歼）
		if (game.flags_aux.field_forts && c.round >= 2 && !c.done) {
			const def_side = game.flags_aux.field_forts === c.att_faction ? "att" : "def"
			if (def_side === "def") {
				// 守方未被溃败/全歼 → 攻方必须撤退
				const def_pcs = pieces_in_space(game, c.space, c.def_faction)
				if (def_pcs.length > 0 && !c.routed) {
					c.winner = "def"
					c.done = true
					logs.push("野战工事：攻方必须撤退！")
					return { done: true, winner: "def", routed: false, logs }
				}
			}
		}

		// 胜负：n4 = 守方总造成 − 攻方总造成
		const n4 = c.cum_att_loss - c.cum_def_loss
		let result
		if (n4 < 0) result = "att"
		else if (n4 > 0) result = "def"
		else result = "draw"

		// 平局前全歼检查：一方无部队 → 对方胜（防止无限平局）
		if (result === "draw") {
			const att_alive = pieces_in_space(game, c.space, c.att_faction).length
			const def_alive = pieces_in_space(game, c.space, c.def_faction).length
			if (att_alive === 0 && def_alive > 0) {
				c.winner = "def"
				c.done = true
				c.overrun = true
				logs.push("攻方全军覆没——守方获胜")
				return { done: true, winner: "def", routed: false, logs }
			}
			if (def_alive === 0 && att_alive > 0) {
				c.winner = "att"
				c.done = true
				c.overrun = true
				logs.push("守方全军覆没——攻方获胜")
				return { done: true, winner: "att", routed: false, logs }
			}
			if (att_alive === 0 && def_alive === 0) {
				// 双方同归于尽：攻方胜（进攻方）
				c.winner = "att"
				c.done = true
				logs.push("双方全军覆没——攻方获胜")
				return { done: true, winner: "att", routed: false, logs }
			}
		}
		// 平局：Massed Grenadiers（#70）判给持卡方（Java y()：仅首轮且持卡方）
		if (result === "draw") {
			const mg_att = side_has_card(game, c, "att", "Massed Grenadiers")
			const mg_def = side_has_card(game, c, "def", "Massed Grenadiers")
			if (c.round === 1 && (mg_att || mg_def)) {
				if (mg_att && !mg_def) {
					result = "att"
					logs.push("平局——Massed Grenadiers 判给攻方")
				} else if (mg_def && !mg_att) {
					result = "def"
					logs.push("平局——Massed Grenadiers 判给守方")
				} else {
					logs.push("平局——继续战斗")
					return { done: false, logs }
				}
			} else {
				logs.push("平局——继续战斗")
				return { done: false, logs }
			}
		}

		// 溃败判定：|n4| >= I()（3，Lancers ±1）
		const thunder = Engine.cards.event_active(game, "Thunder & Lightning")
		let rout_threshold = 3
		const lancers_att = c.battle_cards.att.includes(data.card_name["Lancers"])
		const lancers_def = c.battle_cards.def.includes(data.card_name["Lancers"])
		if (result === "att" && lancers_att) rout_threshold = 2
		if (result === "att" && lancers_def) rout_threshold = 4
		if (result === "def" && lancers_def) rout_threshold = 2
		if (result === "def" && lancers_att) rout_threshold = 4
		const routed = !thunder && Math.abs(n4) >= rout_threshold
		c.winner = result
		c.routed = routed
		logs.push(`${side_name(result === "att" ? c.att_faction : c.def_faction)}获胜${routed ? "（溃败）" : ""}`)

		if (routed) {
			// Lancers（#61）：溃败残兵受损耗（胜方持 Lancers 时）
			const wl = result === "att" ? lancers_att : lancers_def
			if (wl) {
				const loser_pcs = pieces_in_space(game, c.space, result === "att" ? c.def_faction : c.att_faction)
				const loser_sp = sp_of(loser_pcs)
				if (loser_sp > 0) {
					const lr = roll_dice(game, Math.min(loser_sp, 3), false)
					const rm = remove_sp(game, result === "att" ? c.def_faction : c.att_faction, c.space, lr.elim, c)
					if (rm) logs.push(`Lancers：溃败残兵受损耗 ${rm} SP`)
				}
			}
			// Rear Guard（#49）：取消全部溃败损失
			let extra = result === "att" ? c.round_def_disrupt + c.cum_def_disrupt : c.round_att_disrupt + c.cum_att_disrupt
			if (game.flags_aux.rear_guard) {
				extra = 0
				logs.push("后卫：溃败损失被取消")
				delete game.flags_aux.rear_guard
			}
			// 败方额外损失 = 本轮扰乱 + 累计扰乱（溃败时扰乱转损失）
			const loser = result === "att" ? c.def_faction : c.att_faction
			if (extra > 0) {
				apply_casualties(game, c, loser, extra, logs)
			}
			// 胜方持 Lancers → 败方全军消灭
			const winner_lancers = result === "att" ? lancers_att : lancers_def
			if (winner_lancers) {
				const removed = eliminate_all(game, c, loser, c.space)
				logs.push(`Lancers：${side_name(loser)}全军消灭（${removed} SP）`)
			}
		}

		// 指挥官负伤（有损失的一方）
		commander_wounds(game, c, c.att_faction, c.round_def_elim + c.round_def_disrupt, logs)
		commander_wounds(game, c, c.def_faction, c.round_att_elim, logs)

		// 全歼检查
		check_overrun(game, c, logs)
		thunder_overrun_block(game, c)

		c.done = true
		return { done: true, winner: result, routed, logs }
	}

	function side_name(faction) {
		return faction === "FN" || faction === "FS" ? "法军" : "盟军"
	}

	// 每轮伤亡：从对方移除 elim SP
	function apply_round_casualties(game, c, logs) {
		if (c.round_att_elim > 0) {
			const removed = remove_sp(game, c.def_faction, c.space, c.round_att_elim, c)
			logs.push(`守方损失 ${removed} SP`)
		}
		if (c.round_def_elim > 0) {
			const removed = remove_sp(game, c.att_faction, c.space, c.round_def_elim, c)
			logs.push(`攻方损失 ${removed} SP`)
		}
	}

	function apply_casualties(game, c, faction, n, logs) {
		const removed = remove_sp(game, faction, c.space, n, c)
		if (removed) logs.push(`${side_name(faction)}额外损失 ${removed} SP`)
	}

	// 移除 SP：优先单位（1/2/4），不足则将军阵亡；被歼进 elim_pool（战后归还一半）
	function remove_sp(game, faction, sid, n, c) {
		let remaining = n
		let removed = 0
		const pool = c ? c.elim_pool : null
		for (let i = 1; i < game.pieces.length && remaining > 0; i++) {
			const p = game.pieces[i]
			if (p.space !== sid || p.faction !== faction || p.kind !== "unit") continue
			remaining -= p.sp
			removed += p.sp
			p.space = -1 // 被歼池（暂存）
			if (pool) {
				if (!pool[faction]) pool[faction] = []
				pool[faction].push(p.id)
			} else {
				p.space = 0
			}
		}
		if (remaining > 0) {
			for (let i = 1; i < game.pieces.length && remaining > 0; i++) {
				const p = game.pieces[i]
				if (p.space !== sid || p.faction !== faction || p.kind !== "general") continue
				remaining--
				removed++
				Engine.log(game, `将军 ${p.name} 阵亡`)
				p.space = -1
				if (pool) {
					if (!pool[faction]) pool[faction] = []
					pool[faction].push(p.id)
				}
			}
		}
		return removed
	}

	function eliminate_all(game, c, faction, sid) {
		let removed = 0
		for (let i = 1; i < game.pieces.length; i++) {
			const p = game.pieces[i]
			if (p.space !== sid || p.faction !== faction) continue
			removed += p.kind === "unit" ? p.sp : 1
			p.space = -1
			if (!c.elim_pool[faction]) c.elim_pool[faction] = []
			c.elim_pool[faction].push(p.id)
		}
		return removed
	}

	// 指挥官负伤表（03:558-568）：1=本 impulse -1 骰；2-4=评级作废；5=阵亡(战后恢复)；6=阵亡
	function commander_wounds(game, c, faction, losses, logs) {
		if (losses <= 0) return
		const gens = pieces_in_space(game, c.space, faction).filter((p) => p.kind === "general")
		if (!gens.length) return
		for (const g of gens) {
			const roll = utils.roll_die(game, 6)
			if (roll === 1) {
				g.wounded = 1
				logs.push(`${g.name} 负伤（本冲动 -1 骰）`)
			} else if (roll >= 2 && roll <= 4) {
				g.wounded = 2
				logs.push(`${g.name} 重伤（本冲动评级作废）`)
			} else if (roll === 5) {
				g.space = -1
				logs.push(`${g.name} 阵亡`)
			} else {
				g.space = -1
				logs.push(`${g.name} 阵亡`)
			}
		}
	}

	// 全歼检查（w()：Militia 在场时盟军豁免）
	// Thunder & Lightning（#81）：overrun 后该格部队本 impulse 不得离开
	function thunder_overrun_block(game, c) {
		if (c.overrun && Engine.cards.event_active(game, "Thunder & Lightning")) {
			game.flags_aux.overrun_space = c.space
			Engine.log(game, `  雷霆与闪电：${data.space_zh[data.spaces[c.space].name]} 部队本冲动不得离开`)
		}
	}

	function check_overrun(game, c, logs) {
		const att_left = pieces_in_space(game, c.space, c.att_faction).length
		const def_left = pieces_in_space(game, c.space, c.def_faction).length
		const militia_active = Engine.cards.event_active(game, "Militia")
		if (att_left === 0 && !(Engine.turn.side_of(c.att_faction) === "a" && militia_active)) {
			c.overrun = true
			logs.push("攻方被全歼（overrun）")
		}
		if (def_left === 0 && !(Engine.turn.side_of(c.def_faction) === "a" && militia_active)) {
			c.overrun = true
			logs.push("守方被全歼（overrun）")
		}
	}

	// ---------- 战斗结束：掠夺/撤退/归还/插旗 ----------
	function finish_battle(game, logs) {
		const c = game.combat
		if (!c.winner) return
		const loser = c.winner === "att" ? c.def_faction : c.att_faction
		const winner = c.winner === "att" ? c.att_faction : c.def_faction

		// 战后归还被歼池一半（A()：e(c2, (g+b)/2)）
		restore_half(game, c, loser, logs)
		restore_half(game, c, winner, logs)

		// Dragoons 胜战后击杀（#106）
		dragoons_kills(game, c, winner, loser, logs)
		// 龙骑兵追击：胜方有骑兵且胜方侧无 Form Square → +3 骰（5=歼）
		dragoon_pursuit(game, c, winner, loser, logs)

		// 掠夺（C()：1d6 + 败方损失 + 修正）
		loot_roll(game, c, winner, loser, logs)

		// 败方撤退
		retreat(game, c, loser, logs)

		// 旗易手：非堡垒 + 败方是旗主 + 非 Field Fortifications → 胜方插旗
		const sp = data.spaces[c.space]
		const field_forts = !!game.flags_aux.field_forts
		if (!sp.fortress && !field_forts && game.control[c.space] === Engine.turn.side_of(loser)) {
			game.control[c.space] = Engine.turn.side_of(winner)
			logs.push(`${side_name(winner)}夺取 ${data.space_zh[sp.name]} 的控制旗`)
		}
	}

	function restore_half(game, c, faction, logs) {
		const pool = c.elim_pool[faction]
		if (!pool || !pool.length) return
		const half = Math.floor(pool.length / 2)
		if (half <= 0) return
		for (let i = 0; i < half; i++) {
			const p = game.pieces[pool[i]]
			if (!p) continue
			p.space = c.space // 放回战场
		}
		for (let i = half; i < pool.length; i++) {
			const p = game.pieces[pool[i]]
			if (!p) continue
			p.space = 0 // 其余回力池
		}
		logs.push(`${side_name(faction)}战后恢复 ${half} 个单位`)
	}

	// Dragoons（#106）：胜战后掷 3 骰，5/6 各 +1 击杀
	function dragoons_kills(game, c, winner, loser, logs) {
		const dragoons_gen = game.pieces.find((p) => p.kind === "general" && p.faction === winner && p.dragoons)
		if (!dragoons_gen) return
		const rolls = []
		let kills = 0
		for (let i = 0; i < 3; i++) {
			const r = utils.roll_die(game, 6)
			rolls.push(r)
			if (r >= 5) kills++
		}
		if (kills > 0) {
			remove_sp(game, loser, c.space, kills, c)
			logs.push(`龙骑兵追击：${dragoons_gen.name} 掷 ${rolls.join(",")} → ${kills} 击杀`)
		}
	}

	// 龙骑兵追击（y() 后：胜方有骑兵 + 胜方侧无 Form Square）
	function dragoon_pursuit(game, c, winner, loser, logs) {
		if (c.overrun) return
		const winner_pcs = pieces_in_space(game, c.space, winner)
		const has_cavalry = winner_pcs.some((p) => p.kind === "unit" && p.type === 2)
		if (!has_cavalry) return
		// Form Square 在胜方手牌或战斗卡 → 无追击
		const form_square = data.card_name["Form Square"]
		const winner_hand = game.factions[winner].hand
		const att_has_fs = c.battle_cards.att.includes(form_square)
		const def_has_fs = c.battle_cards.def.includes(form_square)
		const side_has_fs = winner === c.att_faction ? att_has_fs : def_has_fs
		if (side_has_fs || winner_hand.includes(form_square)) {
			logs.push("Form Square 阻止龙骑兵追击")
			return
		}
		const pursuit = roll_dice(game, 3, true)
		logs.push(`龙骑兵追击：${pursuit.rolls.join(",")} → ${pursuit.elim} 消灭`)
		if (pursuit.elim > 0) {
			remove_sp(game, loser, c.space, pursuit.elim, c)
		}
	}

	// 掠夺（C()：骰 + 败方损失 + Lancers +2 / Bloody Bagpipes +3 / Field Fortifications -2）
	function loot_roll(game, c, winner, loser, logs) {
		const loser_loss = (winner === c.att_faction ? c.cum_def_loss : c.cum_att_loss)
		let mod = loser_loss
		const lancers = (winner === c.att_faction ? c.battle_cards.att : c.battle_cards.def).includes(data.card_name["Lancers"])
		if (lancers) mod += 2
		if (game.flags_aux.bloody_bagpipes) mod += 3
		if (game.flags_aux.field_forts) mod -= 2
		const roll = utils.roll_die(game, 6) + mod
		if (roll >= 10) {
			game.factions[winner].resources += 2
			logs.push(`${side_name(winner)}大肆掠夺（${roll}）→ +2 资源`)
		} else if (roll >= 6) {
			game.factions[winner].resources++
			logs.push(`${side_name(winner)}掠夺成功（${roll}）→ +1 资源`)
		} else {
			logs.push(`${side_name(winner)}掠夺失败（${roll}）`)
		}
	}

	// 败方撤退：相邻无敌方部队格（优先本方控制）
	function retreat(game, c, loser, logs) {
		const side = Engine.turn.side_of(loser)
		const winner_side = side === "f" ? "a" : "f"
		const conns = data.spaces[c.space].connections || []
		let target = null
		for (const conn of conns) {
			if (pieces_in_space(game, conn.to, winner_side).length > 0) continue
			if (game.control[conn.to] === side) {
				target = conn.to
				break
			}
		}
		if (target === null) {
			for (const conn of conns) {
				if (pieces_in_space(game, conn.to, winner_side).length === 0) {
					target = conn.to
					break
				}
			}
		}
		if (target !== null) {
			for (let i = 1; i < game.pieces.length; i++) {
				const p = game.pieces[i]
				if (p.space === c.space && p.faction === loser && p.space > 0) p.space = target
			}
			logs.push(`${side_name(loser)}撤退到 ${data.space_zh[data.spaces[target].name]}`)
		} else {
			logs.push(`${side_name(loser)}无路可退！`)
		}
	}

	// ---------- 战斗卡骰池修正 ----------
	function battle_card_dice(game, c, card, faction) {
		let d = 0
		// 战斗卡效果仅限打出那一轮（Java：battle cards 轮末经 v() 重置）
		const side = faction === c.att_faction ? "att" : "def"
		if (c.battle_card_round && c.battle_card_round[side] && c.battle_card_round[side][card.name] !== c.round) return 0
		switch (card.name) {
			case "The Cavalry Brigade":
				// 被 Form Square / Lancers 抵消（Java CardFormSquare.c(char)）
				const enemy_side = side === "att" ? "def" : "att"
				const enemy_cards = c.battle_cards[enemy_side] || []
				if (enemy_cards.includes(data.card_name["Form Square"]) || enemy_cards.includes(data.card_name["Lancers"])) {
					return 0
				}
				d += 2
				break
			case "Artillery Duel": d += 2; break
			case "Skirmishers Front!": d += 2; break
			case "With Cold Iron": d += 3; break
			case "The Forlorn Hope": d += 3; break
			case "Militia": d += 2; break
			case "The Wild Geese": d += 2; break
			case "Bloody Bagpipes": d += 2; break
			case "Cuirassiers Charge": d += 2; break
			case "Twelve-Pounders": d += 4; break
			case "Massed Grenadiers": d += 1; break
			case "Riding to the Rescue": d += 1; break
			case "Bombardment": d += (c.siege && c.round <= 2) ? 3 : 0; break // #8 攻城仅 1-2 轮 +3
			case "Fortified Village": d -= 3; break // #30 守方首轮攻方 -3
			default: d = 0
		}
		// Turncoats（#60）：战前损耗，每损失 1 点 = 本战斗各轮 +1 骰
		if (game.flags_aux.turncoats && faction === c.def_faction) {
			d += game.flags_aux.turncoats
		}
		return d
	}

	// 卡牌是否在该侧战斗卡中
	function side_has_card(game, c, side, cardName) {
		const list = (c.battle_cards && c.battle_cards[side]) || []
		return list.includes(data.card_name[cardName])
	}

	// 可打的战斗卡（g 标志，在手牌；f 标志走响应循环）
	function playable_battle_cards(game, c, faction) {
		const hand = game.factions[faction].hand
		const out = []
		for (const n of hand) {
			const card = data.cards[n]
			if (!card.flags.g) continue
			// Sieze the High Ground（#58）：仅战斗首轮可打（Java CardSeizeHighGround.d()：o()==1）
			if (card.name === "Sieze the High Ground" && c.round > 0) continue
			out.push(n)
		}
		return out
	}

	function play_battle_card(game, c, faction, number) {
		const hand = game.factions[faction].hand
		const i = hand.indexOf(number)
		if (i < 0) return false
		hand.splice(i, 1)
		const side = faction === c.att_faction ? "att" : "def"
		if (!c.battle_cards) c.battle_cards = { att: [], def: [] }
		c.battle_cards[side].push(number)
		// 记录打出轮次（Java：战斗卡效果仅限该战斗轮，轮末经 v() 重置）
		// card_phase 在 battle_round 之前（round 尚未自增），故记录 c.round+1
		if (!c.battle_card_round) c.battle_card_round = { att: {}, def: {} }
		c.battle_card_round[side][data.cards[number].name] = (c.round || 0) + 1
		game.deck.discard.push(number)
		Engine.log(game, `${side_name(faction)}打出战斗卡：${data.card_zh[data.cards[number].name] || data.cards[number].name}`)
		return true
	}

	// ---------- 围攻 ----------
	function siege_targets(game, faction) {
		const side = Engine.turn.side_of(faction)
		const out = []
		// Thunder & Lightning 在场：围城被雷雨阻挠（03 §6.1 非 Thunder 才可围城）
		const thunder = Engine.cards.event_active(game, "Thunder & Lightning")
		for (const s of data.spaces) {
			if (!s.name || !s.fortress) continue
			if (game.sieges[s.id]) continue
			if (game.control[s.id] === side) continue
			const pcs = pieces_in_space(game, s.id, faction)
			if (!pcs.length) continue
			if (!pcs.some((p) => p.kind === "general")) continue
			if (thunder) continue // 雷雨阻挠围攻
			out.push(s.id)
		}
		return out
	}

	function start_siege(game, space, faction) {
		const sp = data.spaces[space]
		game.sieges[space] = { besieger: faction, rounds: 0, cum_elim: 0, cum_disrupt: 0 }
		game.combat = {
			siege: true,
			space,
			att_faction: faction,
			def_faction: null,
			round: 0,
			fortress: sp.fortress,
			cum_att_loss: 0,
			cum_def_loss: 0,
			cum_att_disrupt: 0,
			cum_def_disrupt: 0,
			round_logs: [],
			done: false,
			broken: false,
			failed: false,
			battle_cards: { att: [], def: [] },
			card_phase: faction,
			heavy_guns_stuck: game.factions[faction].hand.includes(data.card_name["Heavy Guns Stuck"]) || false,
			elim_pool: {},
		}
		return game.combat
	}

	function siege_round(game) {
		const c = game.combat
		c.round++
		const logs = []
		logs.push(`—— 围攻第 ${c.round} 轮：${data.space_zh[data.spaces[c.space].name]}（要塞 ${c.fortress}）——`)

		const att_dice = dice_pool(game, c, "att")
		const def_dice = dice_pool(game, c, "def")
		const att = roll_dice(game, att_dice, true)
		const def = roll_dice(game, def_dice, false)
		// Sappers & Pioneers：攻方 +1 个 6
		if (c.battle_cards.att.includes(data.card_name["Sappers & Pioneers"])) {
			att.elim++
		}
		logs.push(`攻方掷出 ${att.rolls.join(",")} → ${att.elim} 消灭`)
		logs.push(`守军掷出 ${def.rolls.join(",")} → ${def.elim} 消灭 ${def.disrupt} 扰乱`)

		c.cum_def_loss += att.elim
		c.cum_att_loss += def.elim + def.disrupt
		c.cum_def_disrupt += def.disrupt
		c.round_att_elim = att.elim
		c.round_def_elim = def.elim
		c.round_def_disrupt = def.disrupt
		apply_round_casualties(game, c, logs)
		// 守方指挥将领负伤
		commander_wounds(game, c, def_faction_of(game, c), c.round_att_elim, logs)

		// 破城：攻方本轮消灭 + 守方累计扰乱 >= 要塞等级 且 守方反击消灭 < 攻方强度
		const att_pcs = pieces_in_space(game, c.space, c.att_faction)
		const att_strength = sp_of(att_pcs) + att_pcs.filter((p) => p.kind === "general").length
		if (c.round_att_elim + c.cum_def_disrupt >= c.fortress && c.round_def_elim < att_strength) {
			c.broken = true
			c.done = true
			logs.push(`城破！${data.space_zh[data.spaces[c.space].name]} 陷落`)
			game.control[c.space] = Engine.turn.side_of(c.att_faction)
			delete game.sieges[c.space]
			// 掠夺（03:604：1d6 + max(要塞-轮数,0)）
			const loot = utils.roll_die(game, 6) + Math.max(c.fortress - c.round, 0)
			if (loot >= 6) {
				game.factions[c.att_faction].resources++
				logs.push(`掠夺骰 ${loot} → +1 资源`)
			} else {
				logs.push(`掠夺骰 ${loot}，未达 6`)
			}
			return { done: true, broken: true, logs }
		}
		// 围城全歼（SiegeEngine.w()）：攻方消灭 >= 要塞等级且守军被歼 → 直接破城
		const def_pcs = pieces_in_space(game, c.space, def_faction_of(game, c))
		const def_sp = sp_of(def_pcs)
		if (c.cum_def_loss >= c.fortress && def_sp <= 0) {
			c.broken = true
			c.done = true
			logs.push(`守军全歼！${data.space_zh[data.spaces[c.space].name]} 陷落`)
			game.control[c.space] = Engine.turn.side_of(c.att_faction)
			delete game.sieges[c.space]
			const loot = utils.roll_die(game, 6) + Math.max(c.fortress - c.round, 0)
			if (loot >= 6) {
				game.factions[c.att_faction].resources++
				logs.push(`掠夺骰 ${loot} → +1 资源`)
			}
			return { done: true, broken: true, logs }
		}
		// 守方反击 >= 攻方命中 → 攻城失败（Bombardment/Sappers 允许额外轮）
		const def_hits = c.round_def_elim + c.round_def_disrupt
		const att_hits = c.round_att_elim
		const extra_round = side_has_card(game, c, "att", "Bombardment") || side_has_card(game, c, "att", "Sappers & Pioneers")
		if (def_hits >= att_hits && c.round >= 2 && !extra_round) {
			c.failed = true
			c.done = true
			logs.push("攻城失败，围城解除")
			delete game.sieges[c.space]
			return { done: true, broken: false, failed: true, logs }
		}
		// 轮次上限（要塞等级轮数；Bombardment/Sappers 可超）
		if (c.round >= c.fortress + 1 && !extra_round) {
			c.failed = true
			c.done = true
			logs.push("围攻耗尽（轮次上限），围城解除")
			delete game.sieges[c.space]
			return { done: true, broken: false, failed: true, logs }
		}
		return { done: false, logs }
	}

	function def_faction_of(game, c) {
		const att_side = Engine.turn.side_of(c.att_faction)
		for (let i = 1; i < game.pieces.length; i++) {
			const p = game.pieces[i]
			if (p.space === c.space && p.kind === "unit" && Engine.turn.side_of(p.faction) !== att_side) {
				return p.faction
			}
		}
		return c.att_faction === "FN" ? "SP" : "FN"
	}

	// Sieze the High Ground（#58）对决（Java CardSeizeHighGround.c()）：
	// 双方各掷 1d6 + 己方最高将领半评级（向上取整）；打牌方 +2 且赢平；
	// 胜者选择：+3 战斗骰 或 弃 1 张敌方战斗卡
	function high_ground_duel(game, c, player_faction) {
		const roll_p = utils.roll_die(game, 6)
		const roll_e = utils.roll_die(game, 6)
		const best_rating = (f) => {
			const pcs = pieces_in_space(game, c.space, f).filter((p) => p.kind === "general")
			if (!pcs.length) return 0
			let best = 0
			for (const g of pcs) {
				let r = g.combat
				if (game.flags_aux.bravest_of_brave && game.flags_aux.bravest_of_brave === g.name) r += 1
				if (r > best) best = r
			}
			return Math.ceil(best / 2) // (R+1)/2 向上取整 = ceil(R/2)
		}
		const enemy = player_faction === c.att_faction ? c.def_faction : c.att_faction
		const total_p = roll_p + best_rating(player_faction) + 2 // 打牌方 +2
		const total_e = roll_e + best_rating(enemy)
		const player_wins = total_p >= total_e // 打牌方赢平
		const winner = player_wins ? player_faction : enemy
		return { winner, player_wins, total_p, total_e }
	}

	Object.assign(exports, {
		dice_pool,
		roll_dice,
		start_battle,
		battle_round,
		finish_battle,
		siege_targets,
		start_siege,
		siege_round,
		playable_battle_cards,
		play_battle_card,
		pieces_in_space,
		remove_sp,
		high_ground_duel,
	})

	return exports
}
