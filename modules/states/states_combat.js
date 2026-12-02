"use strict"

/**
 * states_combat：战斗状态机（含战斗卡与响应卡阶段）
 * card_phase(攻方) → card_phase(守方) → response_phase(攻方) → response_phase(守方)
 * → roll → (溃败 → rout_response) → resolve
 */

exports.register = function (states, Engine) {
	const { data, constants: S, utils } = Engine
	let game = null
	exports.set_globals = (g) => (game = g)

	const FACTION_ZH = { FN: "北法", FS: "南法", BR: "英国", SP: "西班牙" }
	const { SEAT_ORDER } = Engine.turn

	function side_name(faction) {
		return faction === "FN" || faction === "FS" ? "法军" : "盟军"
	}

	// 响应时机门（Java GameApp.j() 16 时机；归类为 announce/cards/dice/rout/end_round）
	// 未列出的卡默认仅 "cards"（战斗卡阶段）可用
	const RESPONSE_TIMING = {
		"Rally!": ["dice", "rout"],
		"Rear Guard": ["rout"],
		"Panic": ["dice", "rout"],
		"Sauve qui peut!": ["dice"],
		"To the Death": ["rout", "retreat"],
		"Lancers": ["dice", "rout"],
		"The Hand of God": ["announce", "cards", "dice", "rout", "end_round"],
		"Fog of War: Confusion Reigns at Headquarters": ["announce"],
		"Outflanked!": ["announce"],
		"Form Square": ["cards", "dice"],
		"The Cavalry Brigade": ["cards", "dice", "rout"],
		"Cuirassiers Charge": ["cards", "dice"],
		"Sieze the High Ground": ["cards"],
		"Massed Grenadiers": ["cards", "dice"],
		"Dilatory": ["dice", "rout"],
		"Beaten and Dispersed": ["rout"],
		"Field Fortifications": ["cards"],
		"Fortified Village": ["cards"],
		"Scum of the Earth": ["dice", "rout"],
		"Another Day of Battle": ["end_round"],
		"Loot & Pillage": ["dice", "rout"],
		"Baggage Train Taken": ["dice", "rout"],
		"Train des Equipages": ["cards", "dice", "rout"],
		// 以下三张为移动时机卡（Java：bI() != null 有移动部队时），不走战斗响应
	}

	// 响应卡可用性：f 标志 + 时机门
	function response_cards(game, faction, timing) {
		const hand = game.factions[faction].hand
		const out = []
		const c = game.combat
		const enemy_side = c && faction === c.att_faction ? "def" : "att"
		const enemy_cards = c ? c.battle_cards[enemy_side] || [] : []
		for (const n of hand) {
			const card = data.cards[n]
			if (!card.flags.f) continue
			const timings = RESPONSE_TIMING[card.name]
			if (timings ? timings.includes(timing) : timing === "cards") {
				// Lancers 抵消 Cavalry Brigade（Java CardLancers.a()：对方有 Lancers 时不可打）
				if (card.name === "The Cavalry Brigade" && enemy_cards.includes(data.card_name["Lancers"])) continue
				out.push(n)
			}
		}
		return out
	}

	// 打出响应卡
	function play_response(game, faction, number, ctx) {
		const hand = game.factions[faction].hand
		const i = hand.indexOf(number)
		if (i < 0) return false
		hand.splice(i, 1)
		game.deck.discard.push(number)
		// Java 中响应卡也注册进 battle cards（CardLancers.c() 等：bs().a(this, gy2)）
		// → 溃败阈值/掠夺/追击等检查（c.battle_cards.includes）才能命中
		if (game.combat && !game.combat.siege) {
			const c = game.combat
			const side = faction === c.att_faction ? "att" : "def"
			if (!c.battle_cards[side].includes(number)) {
				c.battle_cards[side].push(number)
				if (!c.battle_card_round) c.battle_card_round = { att: {}, def: {} }
				c.battle_card_round[side][data.cards[number].name] = c.round || 1
			}
		}
		const card = data.cards[number]
		const fn = Engine.cards.response_effects[card.name]
		if (fn) {
			fn(game, faction, ctx)
		} else {
			Engine.log(game, `  ${FACTION_ZH[faction]}打出响应卡：${data.card_zh[card.name] || card.name}（效果待实现）`)
		}
		return true
	}

	// 战斗响应流程：双方各一次响应机会（timing: "cards" / "dice" / "rout"）
	function start_response_phase(game, timing) {
		const c = game.combat
		c.response = { timing, for_faction: c.att_faction, done: {} }
		game.state = "battle_response"
	}

	states.battle_response = {
		inactive: "响应阶段",
		prompt(res) {
			const c = game.combat
			const r = c.response
			if (!r) return
			const faction = r.for_faction
			const cards = response_cards(game, faction, r.timing)
			const timing_zh = r.timing === "cards" ? "战斗卡阶段" : r.timing === "dice" ? "掷骰后" : r.timing === "rout" ? "溃败判定" : "战斗轮结束"
			res.prompt(`${side_name(faction)}（${FACTION_ZH[faction]}）：可打响应卡（${timing_zh}）`)
			for (const n of cards) {
				res.action("response_card", n)
			}
			res.action("pass_response")
		},
		response_card(number) {
			const c = game.combat
			const r = c.response
			const faction = r.for_faction
			const card = data.cards[number]
			const ctx = { space: c.space, timing: r.timing }
			if (r.timing === "rout") {
				ctx.loser_faction = c.winner === "att" ? c.def_faction : c.att_faction
				ctx.retreat = true
			}
			// Another Day of Battle：打出后进入截击选择（2 公国内部队），完成后推进
			if (card && card.name === "Another Day of Battle") {
				const hand = game.factions[faction].hand
				const i = hand.indexOf(number)
				if (i >= 0) {
					hand.splice(i, 1)
					game.deck.discard.push(number)
					Engine.log(game, `${FACTION_ZH[faction]}打出响应卡：再战一日！`)
					game.flags_aux.another_day = true
					// 截击选择：打牌方逐个选 2 公国内部队（可跳过）
					const options = Engine.cards.another_day_interceptable(game, faction)
					if (options.length) {
						game.another_day = { faction, options }
						game.state = "another_day_intercept"
					} else {
						Engine.log(game, "  再战一日：2 公国内无友方部队可截击")
						finish_another_day(game, faction)
					}
					return game
				}
				return game
			}
			// The Cavalry Brigade：+2 骰（掷骰后/rout 时降溃败）——三选一需交互
			if (card && card.name === "The Cavalry Brigade" && r.timing !== "rout") {
				// 进入选择：+2 骰 或 弃 1 张敌军战斗卡
				game.combat.cb_choice = { faction, number }
				game.state = "cb_choice"
				return game
			}
			play_response(game, faction, number, ctx)
			// 响应后继续询问（可再打）或推进
			return game
		},
		pass_response() {
			const c = game.combat
			const r = c.response
			r.done[r.for_faction] = true
			// 双方都 pass 后推进
			const next = r.for_faction === c.att_faction ? c.def_faction : null
			if (next && !r.done[next]) {
				r.for_faction = next
				return game
			}
			const timing = r.timing
			c.response = null
			c.response_done = timing
			advance_after_response(game)
			return game
		},
	}

	// ---------- Cavalry Brigade 选择（+2 骰 / 弃敌军战斗卡） ----------
	states.cb_choice = {
		inactive: "等待对方选择骑兵旅用法",
		prompt(res) {
			const cb = game.combat.cb_choice
			if (!cb) return
			res.prompt(`${FACTION_ZH[cb.faction]}：「骑兵旅」——+2 战斗骰 或 弃 1 张敌军战斗卡？`)
			res.action("cb_dice")
			res.action("cb_discard")
		},
		cb_dice() {
			const cb = game.combat.cb_choice
			if (!cb) return
			const c = game.combat
			play_response(game, cb.faction, cb.number, { space: c.space, timing: "cards" })
			// play_response 已注册 battle_cards（battle_card_dice 提供 +2，仅本轮）
			Engine.log(game, `  ${FACTION_ZH[cb.faction]}：骑兵旅 +2 战斗骰`)
			delete c.cb_choice
			game.state = "battle_response"
			game.active = "Both"
			return game
		},
		cb_discard() {
			const cb = game.combat.cb_choice
			if (!cb) return
			const c = game.combat
			const side = cb.faction === c.att_faction ? "att" : "def"
			// 本卡不注册战斗卡（Java 弃卡选项不注册）；若已通过 play_battle_card 注册则移除
			const self_cards = c.battle_cards[side] || []
			const si = self_cards.indexOf(cb.number)
			if (si >= 0) self_cards.splice(si, 1)
			const enemy_side = cb.faction === c.att_faction ? "def" : "att"
			// 手动移除手牌+弃牌堆（若还在手牌）
			const hand = game.factions[cb.faction].hand
			const i = hand.indexOf(cb.number)
			if (i >= 0) hand.splice(i, 1)
			if (!game.deck.discard.includes(cb.number)) game.deck.discard.push(cb.number)
			game.combat.cb_discard_target = { faction: cb.faction, number: cb.number, enemy_side }
			game.state = "cb_discard"
			return game
		},
	}

	states.cb_discard = {
		inactive: "等待对方选择要弃的战斗卡",
		prompt(res) {
			const c = game.combat
			const t = c.cb_discard_target
			if (!t) return
			res.prompt(`${FACTION_ZH[t.faction]}：选择 1 张敌军战斗卡丢弃`)
			const enemy_cards = c.battle_cards[t.enemy_side] || []
			if (!enemy_cards.length) {
				res.action("cb_discard_none")
			}
			for (const n of enemy_cards) {
				res.action("cb_pick", n)
			}
		},
		cb_pick(number) {
			const c = game.combat
			const t = c.cb_discard_target
			if (!t) return
			const enemy_cards = c.battle_cards[t.enemy_side] || []
			const i = enemy_cards.indexOf(number)
			if (i >= 0) {
				enemy_cards.splice(i, 1)
				// 卡回到弃牌堆（已在 discard 中，无需重复）
				Engine.log(game, `  骑兵旅：敌军战斗卡「${data.card_zh[data.cards[number].name] || data.cards[number].name}」被弃`)
			}
			delete c.cb_discard_target
			delete c.cb_choice
			game.state = "battle_response"
			game.active = "Both"
			return game
		},
		cb_discard_none() {
			const c = game.combat
			const t = c.cb_discard_target
			if (!t) return
			Engine.log(game, "  骑兵旅：敌军无战斗卡可弃")
			delete c.cb_discard_target
			delete c.cb_choice
			game.state = "battle_response"
			game.active = "Both"
			return game
		},
	}

	// ---------- Another Day of Battle 截击选择 ----------
	function finish_another_day(game, faction) {
		const c = game.combat
		const r = c.response
		if (!r) return
		delete game.another_day
		r.done[faction] = true
		const next = r.for_faction === c.att_faction ? c.def_faction : null
		if (next && !r.done[next]) {
			r.for_faction = next
			return
		}
		const timing = r.timing
		c.response = null
		c.response_done = timing
		advance_after_response(game)
	}

	states.another_day_intercept = {
		inactive: "等待对方选择截击部队",
		prompt(res) {
			const ad = game.another_day
			if (!ad) return
			res.prompt(`${FACTION_ZH[ad.faction]}：选择 2 公国内部队截击加入战场（可多次，或结束）`)
			for (const pid of ad.options) {
				const p = game.pieces[pid]
				if (!p) continue
				const sp = data.spaces[p.space]
				res.piece(pid)
			}
			res.action("end_another_day")
		},
		piece(pid) {
			const ad = game.another_day
			if (!ad) return
			const i = ad.options.indexOf(pid)
			if (i < 0) return
			ad.options.splice(i, 1)
			Engine.cards.another_day_intercept_roll(game, ad.faction, pid)
			// 完成后继续选择（可再选）——留在本状态
			return game
		},
		end_another_day() {
			const ad = game.another_day
			if (!ad) return
			finish_another_day(game, ad.faction)
			return game
		},
	}

	// ---------- Sieze the High Ground：胜者选择 ----------
	states.hg_choice = {
		inactive: "等待对方选择高地优势用法",
		prompt(res) {
			const hg = game.hg_duel
			if (!hg) return
			res.prompt(`${FACTION_ZH[hg.winner]} 赢得高地：+3 战斗骰 或 弃 1 张敌军战斗卡？`)
			res.action("hg_dice")
			res.action("hg_discard")
		},
		hg_dice() {
			const hg = game.hg_duel
			if (!hg) return
			const c = game.combat
			c.hg_bonus = hg.winner // dice_pool 消费（本战斗轮 +3）
			Engine.log(game, `  ${FACTION_ZH[hg.winner]}：抢占高地 +3 战斗骰`)
			delete game.hg_duel
			game.state = "battle"
			game.active = "Both"
			return game
		},
		hg_discard() {
			const hg = game.hg_duel
			if (!hg) return
			const c = game.combat
			const enemy_side = hg.winner === c.att_faction ? "def" : "att"
			const enemy_cards = c.battle_cards[enemy_side] || []
			if (!enemy_cards.length) {
				// 无敌卡可弃 → 退化为 +3 骰
				c.hg_bonus = hg.winner
				Engine.log(game, `  ${FACTION_ZH[hg.winner]}：敌军无战斗卡可弃，改为 +3 战斗骰`)
				delete game.hg_duel
				game.state = "battle"
				game.active = "Both"
				return game
			}
			game.hg_discard_target = { winner: hg.winner, enemy_side }
			game.state = "hg_discard"
			return game
		},
	}

	states.hg_discard = {
		inactive: "等待对方选择要弃的战斗卡",
		prompt(res) {
			const t = game.hg_discard_target
			if (!t) return
			res.prompt(`${FACTION_ZH[t.winner]}：选择 1 张敌军战斗卡丢弃`)
			const enemy_cards = game.combat.battle_cards[t.enemy_side] || []
			for (const n of enemy_cards) {
				res.action("hg_pick", n)
			}
		},
		hg_pick(number) {
			const t = game.hg_discard_target
			if (!t) return
			const c = game.combat
			const enemy_cards = c.battle_cards[t.enemy_side] || []
			const i = enemy_cards.indexOf(number)
			if (i >= 0) {
				enemy_cards.splice(i, 1)
				Engine.log(game, `  高地优势：敌军战斗卡「${data.card_zh[data.cards[number].name] || data.cards[number].name}」被弃`)
			}
			delete game.hg_discard_target
			delete game.hg_duel
			game.state = "battle"
			game.active = "Both"
			return game
		},
	}

	// 响应阶段结束后推进
	function advance_after_response(game) {
		const c = game.combat
		if (!c || !c.response_done) return
		const phase = c.response_done
		c.response_done = null
		if (phase === "cards") {
			// 掷骰
			const result = Engine.combat.battle_round(game)
			for (const l of result.logs) Engine.log(game, "  " + l)
			if (!result.done) {
				// 平局续轮：重新战斗卡阶段
				c.card_phase = c.att_faction
				game.state = "battle"
			} else {
				// 掷骰后响应机会（Rally/Panic 等）
				start_response_phase(game, "dice")
			}
		} else if (phase === "dice") {
			// 恐慌损耗结算（Rally 可取消）
			Engine.cards.resolve_panic(game)
			if (c.routed) {
				// 溃败响应（Rear Guard / Cavalry Brigade 降溃败）
				start_response_phase(game, "rout")
			} else {
				// 未溃败：战斗轮结束——Another Day of Battle 续战机会
				start_response_phase(game, "end_round")
			}
		} else if (phase === "rout") {
			Engine.cards.resolve_panic(game)
			if (c.routed) {
				// 仍溃败：战斗结束
				game.state = "battle"
			} else {
				// 溃败被降为撤退（Cavalry Brigade/Rear Guard）：仍有续战机会
				start_response_phase(game, "end_round")
			}
		} else if (phase === "end_round") {
			// Another Day of Battle：若打出则战斗继续一轮
			if (game.flags_aux.another_day) {
				delete game.flags_aux.another_day
				// 续战：重置本轮结果，但保留累计损失与战场态势
				const oc = game.combat
				oc.winner = null
				oc.routed = false
				oc.done = false
				oc.round-- // battle_round() 会自增回本轮序号
				oc.card_phase = oc.att_faction
				game.state = "battle"
				Engine.log(game, "  再战一日：战斗继续一轮！")
			} else {
				game.state = "battle"
			}
		}
	}

	states.battle = {
		inactive: "战斗中",
		prompt(res) {
			const c = game.combat
			if (!c) return
			if (c.done) {
				res.prompt(`战斗结束：${c.winner === "att" ? "攻方" : "守方"}获胜${c.routed ? "（溃败）" : ""}`)
				res.action("resolve")
			} else if (c.card_phase) {
				const faction = c.card_phase
				const side = faction === c.att_faction ? "攻方" : "守方"
				res.prompt(`${side}（${FACTION_ZH[faction]}）：选择战斗卡或跳过`)
				for (const n of Engine.combat.playable_battle_cards(game, c, faction)) {
					res.action("play_battle_card", n)
				}
				res.action("skip_battle_cards")
			} else {
				res.prompt(`战斗进行中（第 ${c.round} 轮）——掷骰`)
				res.action("roll")
			}
		},
		play_battle_card(number) {
			const c = game.combat
			const card = data.cards[number]
			Engine.combat.play_battle_card(game, c, c.card_phase, number)
			// The Cavalry Brigade（#2）：+2 骰 / 弃敌卡 二选一（Java CardFormSquare.c()）
			if (card && card.name === "The Cavalry Brigade") {
				game.combat.cb_choice = { faction: c.card_phase, number }
				game.state = "cb_choice"
				return game
			}
			// Sieze the High Ground（#58）：打出后立即对决（Java CardSeizeHighGround.c()）
			if (card && card.name === "Sieze the High Ground" && !c.siege) {
				const duel = Engine.combat.high_ground_duel(game, c, c.card_phase)
				const zh = (f) => FACTION_ZH[f]
				Engine.log(game, `  抢占高地对决：${zh(c.card_phase)} ${duel.total_p}（含+2） vs ${zh(c.card_phase === c.att_faction ? c.def_faction : c.att_faction)} ${duel.total_e} → ${zh(duel.winner)}胜`)
				game.hg_duel = { winner: duel.winner, player: c.card_phase }
				game.state = "hg_choice"
				game.active = Engine.setup.role_of(duel.winner)
			}
			return game
		},
		skip_battle_cards() {
			const c = game.combat
			const next = c.card_phase === c.att_faction ? c.def_faction : null
			if (next) {
				c.card_phase = next
			} else {
				c.card_phase = null
				// 战斗卡阶段结束 → 响应阶段（after battle cards）
				c.response_done = null
				start_response_phase(game, "cards")
			}
			return game
		},
		roll() {
			const c = game.combat
			// 直接掷骰（无战斗卡时由 skip 进入响应；此处兼容直接 roll）
			const result = Engine.combat.battle_round(game)
			for (const l of result.logs) Engine.log(game, "  " + l)
			if (!result.done) {
				c.card_phase = c.att_faction
			} else {
				start_response_phase(game, "dice")
			}
			return game
		},
		resolve() {
			const logs = []
			Engine.combat.finish_battle(game, logs)
			for (const l of logs) Engine.log(game, "  " + l)
			game.combat = null
			if (game.movement) {
				game.state = "move_select_space"
			} else {
				game.state = "cp_phase"
			}
			return game
		},
	}

	// ---------- 围城 ----------
	states.siege_select = {
		inactive: "等待对方选择围城目标",
		prompt(res) {
			const { faction } = game.card_play
			res.prompt(`${FACTION_ZH[faction]}：选择围城目标`)
			for (const sid of Engine.combat.siege_targets(game, faction)) {
				res.space(sid)
			}
			res.action("cancel_siege")
		},
		space(sid) {
			const { faction } = game.card_play
			Engine.combat.start_siege(game, sid, faction)
			game.state = "siege_round"
			game.active = "Both"
		},
		cancel_siege() {
			game.state = "cp_phase"
		},
	}

	states.siege_round = {
		inactive: "围城中",
		prompt(res) {
			const c = game.combat
			if (c.done) {
				res.prompt(c.broken ? "城破！" : "围城结束")
				res.action("siege_done")
			} else if (c.card_phase) {
				const faction = c.card_phase
				res.prompt(`${FACTION_ZH[faction]}：选择战斗卡或跳过（围攻第 ${c.round} 轮）`)
				for (const n of Engine.combat.playable_battle_cards(game, c, faction)) {
					res.action("play_siege_card", n)
				}
				res.action("skip_siege_cards")
			} else {
				res.prompt(`围攻第 ${c.round} 轮（要塞 ${c.fortress}）——掷骰`)
				res.action("siege_roll")
				res.action("siege_abandon")
			}
		},
		play_siege_card(number) {
			const c = game.combat
			Engine.combat.play_battle_card(game, c, c.card_phase, number)
			return game
		},
		skip_siege_cards() {
			game.combat.card_phase = null
			return game
		},
		siege_roll() {
			const result = Engine.combat.siege_round(game)
			for (const l of result.logs) Engine.log(game, "  " + l)
			return game
		},
		siege_abandon() {
			game.combat = null
			game.state = "cp_phase"
			game.active = Engine.setup.role_of(game.card_play.faction)
		},
		siege_done() {
			game.combat = null
			game.state = "cp_phase"
			game.active = Engine.setup.role_of(game.card_play.faction)
		},
	}
}
