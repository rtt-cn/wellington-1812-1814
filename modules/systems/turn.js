"use strict"

/**
 * turn：回合（年）骨架 + 发牌 + impulse 轮转
 * 阶段序列（analysis/01-回合流程.md 01:85-97）：
 *   start_of_year → impulse_phase → attrition → guerilla → resource_balancing
 *   → conquest → peace_check → interphase（VP/增援/部署/重发牌）→ 事件清理 → 终局
 *
 * 座位顺序 = bB 顺序：[BR, FS, SP, FN]（GameApp.java:171-174）
 * 2 人局：French 控制 FN+FS，Allied 控制 BR+SP（S() 按玩家数分派）
 * 任一其他阵营手牌空 → impulse 阶段结束（cz()）
 */

module.exports = function (Engine) {
	const { data, constants: S, utils } = Engine
	const exports = {}

	// 座位顺序（bB 构建顺序）
	const SEAT_ORDER = [S.BR, S.FS, S.SP, S.FN]
	// 家卡数（F()：英国 3，其余 2）
	const HOME_CARDS = { BR: 3, FN: 2, FS: 2, SP: 2 }
	// 家卡堆归属
	const HOME_DECK_OF = { BR: "BR", SP: "SP", FN: "FR", FS: "FR" }
	// 1813 开局移除的 4 张卡（bE.J()）
	const CARDS_1813_REMOVED = [38, 99, 4, 6]
	const EVENTS_1813_ACTIVE = ["Russian Front", "Viceroys Overthrown"]

	// 下一阶段（按 01:85-97 序列；interphase 递增年份后回到 start_of_year）
	const PHASE_SEQUENCE = [
		"start_of_year",
		"impulse_phase",
		"attrition",
		"guerilla",
		"resource_balancing",
		"conquest",
		"peace_check",
		"interphase",
		"cleanup",
	]

	function next_phase(game) {
		const i = PHASE_SEQUENCE.indexOf(game.phase || "start_of_year")
		return PHASE_SEQUENCE[(i + 1) % PHASE_SEQUENCE.length]
	}

	// ---------- 年初（cS()，01:109-122） ----------
	function begin_year(game) {
		game.turn++
		game.phase = "start_of_year"
		game.impulse = 0
		game.impulse_round = 0

		// 洗主牌堆 + 洗 3 个家卡堆（SP/BR/FR；PT 无家卡）
		game.deck.main = utils.shuffle(game, game.deck.main)
		for (const k of Object.keys(game.home_decks)) {
			game.home_decks[k] = utils.shuffle(game, game.home_decks[k])
		}

		// 1813 开局：移除 4 张 1812 专属卡 + 注册激活事件
		if (game.year === 1813 && game.turn === 1) {
			for (const n of CARDS_1813_REMOVED) {
				const i = game.deck.main.indexOf(n)
				if (i >= 0) game.deck.main.splice(i, 1)
			}
			for (const name of EVENTS_1813_ACTIVE) game.events[name] = "FN"
		}

		if (game.turn === 1) {
			// 首回合：补家卡 + 6 轮主牌发牌（发满后按 Java G() 压缩到 8）
			for (const f of SEAT_ORDER) {
				deal_home_cards(game, f, HOME_CARDS[f])
			}
			for (let r = 0; r < 6; r++) {
				for (const f of SEAT_ORDER) {
					const c = Engine.cards.draw_main(game)
					if (c !== undefined) game.factions[f].hand.push(c)
				}
			}
			for (const f of SEAT_ORDER) {
				while (game.factions[f].hand.length > S.HAND_SIZE) {
					const i = utils.randint(game, game.factions[f].hand.length)
					game.factions[f].hand.splice(i, 1)
				}
			}
			Engine.log(game, `发牌：${SEAT_ORDER.map((f) => `${f}${game.factions[f].hand.length}张`).join(" ")}`)
		}
		// 后续回合手牌由 interphase 的 cl() 重建
		Engine.log(game, `=== ${game.year} 年开始（第 ${game.turn} 回合）===`)
		return game
	}

	// 补家卡（F()）
	function deal_home_cards(game, faction, n) {
		const stack = game.home_decks[HOME_DECK_OF[faction]]
		for (let i = 0; i < n; i++) {
			if (!stack.length) break
			game.factions[faction].hand.push(stack.shift())
		}
	}

	// ---------- impulse 轮转（cz()，01:126-151；字节码定案：
	// 当前玩家出完牌后，其他阵营任一空手 → 阶段结束（n2=1）；
	// 其他阵营都还有牌 → 继续下一家（n2=0）） ----------
	// 进入 impulse 阶段：从起始阵营（bI = X(1) = BR）开始
	function start_impulse(game) {
		game.phase = "impulse_phase"
		game.impulse_ctx = {
			round: 1,
			index: -1, // SEAT_ORDER 内位置（-1 → 下一次取 0 = BR）
			impulse_no: 0,
		}
		Engine.log(game, "=== 冲动阶段 ===")
		// 1812 抢出（cK()）：手牌唯一最多的阵营可先发冲动（仅 1812 年）
		if (game.year === 1812) {
			const preempt = preempt_faction(game)
			if (preempt) {
				Engine.log(game, `${preempt} 手牌最多——可抢出！`)
				return { preempt }
			}
		}
		return next_impulse(game)
	}

	// 手牌唯一最多的阵营（并列 → null；仅当多于起始阵营 BR 时才可抢）
	function preempt_faction(game) {
		let best = null
		let best_n = 0
		let unique = true
		for (const f of SEAT_ORDER) {
			const n = game.factions[f].hand.length
			if (n > best_n) {
				best = f
				best_n = n
				unique = true
			} else if (n === best_n) {
				unique = false
			}
		}
		if (!unique || !best) return null
		if (best === S.BR) return null // 起始玩家无需抢出
		if (best_n <= game.factions[S.BR].hand.length) return null
		return best
	}

	// 推进到下一个阵营的 impulse；返回 {faction} 或 {done}
	function next_impulse(game) {
		const ctx = game.impulse_ctx
		const prev = ctx.index
		ctx.index = (ctx.index + 1) % SEAT_ORDER.length
		if (ctx.index === 0 && prev !== -1) ctx.round++
		ctx.impulse_no++
		const faction = SEAT_ORDER[ctx.index]
		game.flags_aux.impulse_played = false
		// 泥泞标记/overrun 限制：每轮清除
		game.mud_markers = []
		delete game.flags_aux.overrun_space
		// 该阵营手牌空 → 自动跳过（v() 无牌可出）
		if (!game.factions[faction].hand.length) {
			return advance_impulse(game)
		}
		Engine.log(game, `${faction} 第 ${ctx.impulse_no} 个冲动（第 ${ctx.round} 轮）`)
		return { faction }
	}

	// 当前阵营完成一次 impulse（出牌/抽卡/结束）后调用
	function advance_impulse(game) {
		const ctx = game.impulse_ctx
		const current = SEAT_ORDER[ctx.index]
		// 检查其他阵营手牌：任一家空 → 阶段结束
		for (const f of SEAT_ORDER) {
			if (f === current) continue
			if (!game.factions[f].hand.length) {
				Engine.log(game, `${f} 手牌打空，冲动阶段结束`)
				return { done: true }
			}
		}
		return next_impulse(game)
	}

	// 终局触发（01:445-462）：返回阵营字符 'f'/'a' 或 null
	function check_game_end(game) {
		// 零钥匙
		if (Engine.map.keys_controlled(game, "a") === 0) return "f" // 法军征服西班牙
		if (Engine.map.keys_controlled(game, "f") === 0) return "a" // 西班牙解放
		return null
	}

	// 终局计分（01:453-464）：返回 {winner_side, winner_role, report}
	function final_scoring(game) {
		const report = []
		// 每家 VP：控钥×2 + 马德里控制 + 资源
		const vp = {}
		for (const f of [S.BR, S.FN, S.FS, S.SP]) {
			const keys = keys_of_faction(game, f)
			let v = keys * 2
			if (Engine.map.controller(game, Engine.map.MADRID) === side_of(f)) v += 2
			v += game.factions[f].resources
			vp[f] = v
			report.push(`${FACTION_ZH[f]} VP=${v}（钥匙${keys} 资源${game.factions[f].resources}）`)
		}
		// 阵营合并
		let allied = vp[S.BR] + vp[S.SP]
		const french = vp[S.FN] + vp[S.FS]
		report.push(`盟军(英+西)=${allied} vs 法军(北+南)=${french}`)
		let winner = allied > french ? "a" : "f"
		// 西班牙 VP 加成（SpainSide.j()：西控 KEY 查表 6/5/4/2/1 → 盟军）
		const sp_keys = Engine.map.keys_controlled_by_faction(game, "SP")
		const sp_bonus = sp_keys >= 10 ? 6 : sp_keys >= 8 ? 5 : sp_keys >= 6 ? 4 : sp_keys >= 4 ? 2 : sp_keys >= 2 ? 1 : 0
		if (sp_bonus > 0) {
			allied += sp_bonus
			report.push(`西班牙加成（KEY ${sp_keys}）→ 盟军 +${sp_bonus}`)
			if (allied > french) winner = "a"
		}
		// 个人冠军
		let champion = null
		if (winner === "a") {
			champion = vp[S.BR] >= vp[S.SP] ? "英国" : "西班牙"
		} else {
			champion = vp[S.FN] >= vp[S.FS] ? "北法" : "南法"
		}
		report.push(`阵营胜者：${winner === "a" ? "盟军" : "法军"}；个人冠军：${champion}`)
		return { winner_side: winner, winner_role: winner === "a" ? S.ALLIED : S.FRENCH, report }
	}

	const FACTION_ZH = { FN: "北法", FS: "南法", BR: "英国", SP: "西班牙" }

	function side_of(faction) {
		return faction === S.FN || faction === S.FS ? "f" : "a"
	}

	function keys_of_faction(game, faction) {
		// 钥匙按控制阵营字符归并（M5 细化：具体阵营归属）
		const side = side_of(faction)
		return Engine.map.keys_controlled(game, side)
	}

	// ---------- 损耗阶段（ck()，01:153-161） ----------
	// 每个行省内每个敌方单位掷 1d6，出 6 记 1 损失
	// 修正：法军 + Naval Support 豁免；Chasseurs & Hussars 减半
	function attrition_phase(game) {
		const logs = []
		let total = 0
		for (const s of data.spaces) {
			if (!s.name) continue
			const side = game.control[s.id]
			if (!side) continue
			let dice_total = 0
			const targets = []
			for (let i = 1; i < game.pieces.length; i++) {
				const p = game.pieces[i]
				if (p.space !== s.id) continue
				if (Engine.turn.side_of(p.faction) === side) continue // 本方控制省内的本方单位无损
				// 法军 + Naval Support 港口豁免
				if (side === "f" && game.flags_aux.naval_support && s.economy > 0) continue
				if (p.kind === "unit") {
					targets.push(p)
					dice_total += 1
				}
			}
			if (!dice_total) continue
			// Chasseurs & Hussars：损耗减半 (n5+1)/2
			if (game.flags_aux.chasseurs) {
				dice_total = Math.floor((dice_total + 1) / 2)
			}
			for (let i = 0; i < dice_total; i++) {
				const roll = utils.roll_die(game, 6)
				if (roll === 6 && targets.length) {
					const p = targets.shift()
					p.space = 0
					total++
					logs.push(`损耗：${data.space_zh[s.name]} 的 ${p.name || p.faction} 损失（骰 ${roll}）`)
				}
			}
		}
		if (logs.length) for (const l of logs) Engine.log(game, "  " + l)
		Engine.log(game, `损耗阶段结束，共 ${total} 个单位损失`)
		return total
	}

	// ---------- 游击（cy()，01:163-170） ----------
	// 触发：西班牙 s 标志（Royalist Dissent 事件）且盟军暂领先
	// 每行省掷骰：>3（+1 若邻省有西军/西旗）→ 插西班牙旗
	function guerilla_phase(game) {
		const logs = []
		let placed = 0
		const sp_flag = game.events["Royalist Dissent"] || game.flags_aux.royalist_dissent
		if (!sp_flag) {
			Engine.log(game, "游击阶段：西班牙标志未激活，跳过")
			return 0
		}
		for (const s of data.spaces) {
			if (!s.name || s.nation !== "SP") continue
			if (game.control[s.id] === "a") continue
			if (s.fortress) continue
			if (sp_of_side(game, s.id, "f") > 0) continue // 法军驻守
			const adj_allied = (s.connections || []).some((c) => sp_of_side(game, c.to, "a") > 0 || game.control[c.to] === "a")
			const roll = utils.roll_die(game, 6) + (adj_allied ? 1 : 0)
			if (roll > 3) {
				game.control[s.id] = "a"
				placed++
				logs.push(`游击：${data.space_zh[s.name]} 插西班牙旗（骰 ${roll}）`)
			}
		}
		for (const l of logs) Engine.log(game, "  " + l)
		Engine.log(game, `游击阶段：${placed} 个公国插西旗`)
		return placed
	}

	function sp_of_side(game, sid, side) {
		let total = 0
		for (let i = 1; i < game.pieces.length; i++) {
			const p = game.pieces[i]
			if (p.space === sid && p.kind === "unit" && Engine.turn.side_of(p.faction) === side) total += p.sp
		}
		return total
	}

	// ---------- 资源压顶（cO()，01:172-178） ----------
	function resource_balancing(game) {
		let changed = false
		for (const f of [S.BR, S.FN, S.FS, S.SP]) {
			if (game.factions[f].resources > S.RESOURCE_MAX) {
				game.factions[f].resources = S.RESOURCE_MAX
				changed = true
			}
		}
		return changed
	}

	// ---------- 征服（co()，01:180-191） ----------
	// 返回 {end: sideChar}（游戏结束）或 {political: bool}
	function conquest_phase(game) {
		// 钥匙检查
		if (Engine.map.keys_controlled(game, "a") === 0) return { end: "f", reason: "西班牙被法军征服" }
		if (Engine.map.keys_controlled(game, "f") === 0) return { end: "a", reason: "西班牙获得解放" }
		// 马德里政治征服
		if (Engine.map.controller(game, Engine.map.MADRID) === "f") {
			const french_keys = Engine.map.keys_controlled(game, "f")
			const target = Engine.cards.event_active(game, "War Without End") ? 9 : 8
			// Appeal 修正：强打卡 +N；Eagles Come South -3
			let appeal = game.flags_aux.appeal || 0
			if (game.flags_aux.eagles_come_south) appeal -= 3
			const mod = Math.floor(french_keys / 3) + appeal
			const roll = utils.roll_die(game, 6)
			if (roll + mod >= target) {
				return { end: "f", reason: `马德里政治征服成功（骰 ${roll}+${mod} >= ${target}）` }
			}
			Engine.log(game, `政治征服骰 ${roll}+${mod}，未达 ${target}`)
		}
		return { end: null }
	}

	// ---------- 和平检查（cG()/cH()，01:195-202） ----------
	function peace_check(game) {
		if (game.year >= 1814) return { end: true, reason: "1814 年强制终局" }
		if (Engine.cards.event_active(game, "War Without End")) return { end: false }
		const roll = utils.roll_die(game, 6)
		if (roll === 6) return { end: true, reason: `和平骰 ${roll}` }
		return { end: false }
	}

	// ---------- 增援掷骰（04:278-280） ----------
	// 返回每家 {faction, cp}
	function reinforcement_rolls(game) {
		const out = []
		// 法国（FN/FS 各自掷）：1d6 + 事件修正 → 映射
		const fr_mod = (Engine.cards.event_active(game, "Russian Front") ? 2 : 0) +
			(Engine.cards.event_active(game, "Disaster on the Rhine") ? 2 : 0) +
			(Engine.cards.event_active(game, "Italian Adventure") ? 1 : 0) +
			(Engine.cards.event_active(game, "The Emperor Beckons") ? 1 : 0) +
			(Engine.cards.event_active(game, "Royalist Dissent") ? 1 : 0) -
			(Engine.cards.event_active(game, "The Eagles Come South") ? 3 : 0)
		for (const f of [S.FN, S.FS]) {
			const roll = utils.roll_die(game, 6) + fr_mod
			const cp = fr_reinforce_cp(roll)
			out.push({ faction: f, cp, roll })
			Engine.log(game, `${f} 增援骰 ${roll}（含修正 ${fr_mod}）→ ${cp} CP`)
		}
		// 英国：4d6（Other Wellesley +1 骰；Lord Richard Resigns −1 骰）；Lisboa 非英控 −4、Porto 非英控 −2
		let br_dice = 4
		if (Engine.cards.event_active(game, "The Other Wellesley")) br_dice++
		if (Engine.cards.event_active(game, "Lord Richard Resigns")) br_dice--
		let br_cp = 0
		for (let i = 0; i < br_dice; i++) br_cp += utils.roll_die(game, 6)
		if (Engine.map.controller(game, data.space_name["Lisboa"]) !== "a") br_cp -= 4
		if (Engine.map.controller(game, data.space_name["Porto"]) !== "a") br_cp -= 2
		out.push({ faction: S.BR, cp: Math.max(0, br_cp), roll: br_cp })
		Engine.log(game, `英国增援 ${br_dice}d6 = ${br_cp} CP`)
		// 西班牙：2d6 + 西控 KEY/2
		const sp_keys = Engine.map.keys_controlled(game, "a")
		const sp_roll = utils.roll_die(game, 6) + utils.roll_die(game, 6)
		const sp_cp = sp_roll + Math.floor(sp_keys / 2)
		out.push({ faction: S.SP, cp: sp_cp, roll: sp_roll })
		Engine.log(game, `西班牙增援 2d6=${sp_roll} + KEY${Math.floor(sp_keys / 2)} → ${sp_cp} CP`)
		return out
	}

	// 法国增援骰 → CP 映射（04:278）
	function fr_reinforce_cp(roll) {
		if (roll >= 10) return -4
		if (roll === 9) return -2
		if (roll === 8) return 0
		if (roll === 7) return 2
		if (roll === 6) return 3
		if (roll >= 4) return 4
		if (roll >= 2) return 6
		return 8
	}

	// ---------- Interphase：VP（cP()，01:219） ----------
	function interphase_vp(game) {
		const logs = []
		// 马德里控制者 +1 VP
		const madrid = Engine.map.controller(game, Engine.map.MADRID)
		if (madrid === "f") {
			game.players[S.FRENCH].vp++
			logs.push("马德里：法军 +1 VP")
		} else if (madrid === "a") {
			game.players[S.ALLIED].vp++
			logs.push("马德里：盟军 +1 VP")
		}
		// 里斯本/直布罗陀法军控制 → 各 +1 VP
		for (const name of ["Lisboa", "Gibraltar"]) {
			if (Engine.map.controller(game, data.space_name[name]) === "f") {
				game.players[S.FRENCH].vp++
				logs.push(`${data.space_zh[data.space_name[name]]}：法军 +1 VP`)
			}
		}
		for (const l of logs) Engine.log(game, "  " + l)
		return logs
	}

	// ---------- Interphase：重发牌（cl()，01:221 / 4.1） ----------
	function redeal(game) {
		// 弃全部手牌与家卡 → 洗家卡堆+主牌堆 → 每家抽 6 → 补家卡
		for (const f of SEAT_ORDER) {
			const hand = game.factions[f].hand
			game.deck.discard = game.deck.discard.concat(hand)
			hand.length = 0
		}
		// 家卡洗回各自堆
		for (const k of Object.keys(game.home_decks)) {
			game.home_decks[k] = utils.shuffle(game, game.home_decks[k])
		}
		game.deck.main = utils.shuffle(game, game.deck.main.concat(game.deck.discard))
		game.deck.discard = []
		for (const f of SEAT_ORDER) {
			for (let i = 0; i < 6; i++) {
				const c = Engine.cards.draw_main(game)
				if (c !== undefined) game.factions[f].hand.push(c)
			}
		}
		// 手牌 >8 压缩
		for (const f of SEAT_ORDER) {
			while (game.factions[f].hand.length > S.HAND_SIZE) {
				const i = utils.randint(game, game.factions[f].hand.length)
				game.factions[f].hand.splice(i, 1)
			}
		}
		for (const f of SEAT_ORDER) {
			deal_home_cards(game, f, HOME_CARDS[f])
			while (game.factions[f].hand.length > S.HAND_SIZE) {
				const i = utils.randint(game, game.factions[f].hand.length)
				game.factions[f].hand.splice(i, 1)
			}
		}
		Engine.log(game, `重发牌：${SEAT_ORDER.map((f) => `${f}${game.factions[f].hand.length}张`).join(" ")}`)
	}

	Object.assign(exports, {
		next_phase,
		begin_year,
		start_impulse,
		next_impulse,
		advance_impulse,
		attrition_phase,
		guerilla_phase,
		preempt_faction,
		resource_balancing,
		conquest_phase,
		peace_check,
		reinforcement_rolls,
		interphase_vp,
		redeal,
		check_game_end,
		final_scoring,
		side_of,
		PHASE_SEQUENCE,
		SEAT_ORDER,
		HOME_CARDS,
		HOME_DECK_OF,
	})

	return exports
}
