"use strict"

/**
 * states_action：出牌状态机
 * - card_play：当前阵营选牌（E 事件 / C 指挥点）、花资源抽卡、结束冲动
 * - cp_phase：指挥点菜单（M2 仅 End；M3+ 逐步加入 Move/Flag/Replacements/Siege/Change/Modify）
 *
 * Java v() 语义（字节码定案）：
 *   +卡（j）→ 本阵营继续出牌（++f）；非+卡 → 本 impulse 结束（++e）
 *   花 1 资源抽 1 卡 → 当作一次出牌（结束本 impulse）
 */

exports.register = function (states, Engine) {
	const { data, constants: S, utils } = Engine
	let game = null
	exports.set_globals = (g) => (game = g)

	const { SEAT_ORDER } = Engine.turn
	const FACTION_ZH = { FN: "北法", FS: "南法", BR: "英国", SP: "西班牙" }

	function current_faction() {
		// 1812 抢出 / 先发冲动：指定方立即出牌
		if (game.flags_aux.preempt_faction) return game.flags_aux.preempt_faction
		if (game.flags_aux.bonus_faction) return game.flags_aux.bonus_faction
		return SEAT_ORDER[game.impulse_ctx.index]
	}

	function role_of(faction) {
		return Engine.setup.role_of(faction)
	}

	// 阵营对立角色（French ↔ Allied）
	function opposite_role(faction) {
		return role_of(faction) === "French" ? "Allied" : "French"
	}

	// 移动响应卡（Java：bI() != null 有移动部队时 Mud/Stragglers/Column Harassed 可打）
	const MOVE_RESPONSE_CARDS = ["Mud, Mud & More Mud", "Stragglers", "Column Harassed"]

	function move_response_available(game, mover_faction) {
		const enemy_role = opposite_role(mover_faction)
		for (let i = 1; i < game.pieces.length; i++) {
			const p = game.pieces[i]
			if (!p || p.space <= 0) continue
			if (role_of(p.faction) !== enemy_role) continue
			const hand = game.factions[p.faction].hand
			if (hand.some((n) => MOVE_RESPONSE_CARDS.includes(data.cards[n].name))) return true
		}
		return false
	}

	// 移动响应卡可打者（敌方任一有卡阵营）
	function move_response_factions(game, mover_faction) {
		const enemy_role = opposite_role(mover_faction)
		const out = []
		for (const f of [S.BR, S.SP, S.FN, S.FS]) {
			if (role_of(f) !== enemy_role) continue
			const hand = game.factions[f].hand
			if (hand.some((n) => MOVE_RESPONSE_CARDS.includes(data.cards[n].name))) out.push(f)
		}
		return out
	}

	// 结束当前阵营 impulse → 先发冲动插入 / 轮转
	function finish_impulse(game) {
		// 先发冲动待消费（General Staff 2CP / Seize the Initiative 3CP）
		if (game.flags_aux.pending_bonus && !game.flags_aux.bonus_faction) {
			const b = game.flags_aux.pending_bonus
			game.flags_aux.bonus_faction = b.faction
			game.flags_aux.bonus_cp = b.cp
			game.flags_aux.pending_bonus = null
			game.state = "card_play"
			game.active = role_of(b.faction)
			Engine.log(game, `${FACTION_ZH[b.faction]} 先发冲动（${b.cp} CP）！`)
			return
		}
		// bonus 冲动/抢出结束 → 清除并正常轮转
		if (game.flags_aux.bonus_faction) {
			delete game.flags_aux.bonus_faction
			delete game.flags_aux.bonus_cp
		}
		if (game.flags_aux.preempt_faction) {
			delete game.flags_aux.preempt_faction
		}
		const r = Engine.turn.advance_impulse(game)
		if (r.done) {
			game.state = "attrition"
			game.active = "Both"
		} else {
			game.state = "card_play"
			game.active = role_of(r.faction)
		}
	}

	// ---------- 出牌 ----------
	states.card_play = {
		inactive: "等待对方出牌",
		prompt(res) {
			const faction = current_faction()
			const zh = FACTION_ZH[faction]
			const ctx = game.impulse_ctx
			res.prompt(`${zh}（${faction}）：选择一张牌打出（第 ${ctx.impulse_no} 个冲动，第 ${ctx.round} 轮）`)
			const hand = game.factions[faction].hand
			// 每张手牌一个动作（前端渲染成可点击按钮/卡牌）
			for (const n of hand) {
				res.action("play_card", n)
			}
			// 花 1 资源抽 1 卡（R()：仅未出牌、资源>0、手牌<8）
			if (game.flags_aux.impulse_played !== true && game.factions[faction].resources > 0 && hand.length < S.HAND_SIZE) {
				res.action("spend_resource")
			}
			// 弃牌换增援（HandDisplay.G()：每弃 1 张 = ops SP 增援）
			for (const n of hand) {
				res.action("discard_for_reinforce", n)
			}
			// 结束冲动（Java "R or S" 菜单的 E）
			res.action("end_impulse")
		},
		play_card(number) {
			const faction = current_faction()
			const card = data.cards[number]
			if (!card) return
			const has_event = Engine.cards.event_available(game, card, faction)
			if (has_event) {
				// 事件/CP 双选：进入 choose_usage 状态
				game.card_play = { faction, number, usage: null }
				game.state = "choose_usage"
			} else {
				// 只能作 CP（f/g 标志卡等）
				use_as_cp(game, faction, number)
			}
		},
		spend_resource() {
			const faction = current_faction()
			if (game.flags_aux.impulse_played) return // 本 impulse 已出过牌
			if (game.factions[faction].resources <= 0) return
			if (game.factions[faction].hand.length >= S.HAND_SIZE) return
			game.factions[faction].resources--
			Engine.cards.draw_to_hand(game, faction, 1)
			game.flags_aux.impulse_played = true
			Engine.log(game, `${FACTION_ZH[faction]} 花费 1 资源抽 1 张牌`)
			finish_impulse(game)
		},
		discard_for_reinforce(number) {
			const faction = current_faction()
			const hand = game.factions[faction].hand
			if (!hand.includes(number)) return
			// 选格放置（Java HandDisplay.G()：弃牌换增援）
			game.discard_pending = { faction, number }
			game.state = "discard_space"
		},
		end_impulse() {
			finish_impulse(game)
		},
	}

	// ---------- 事件/CP 选择 ----------
	states.choose_usage = {
		inactive: "等待对方选择",
		prompt(res) {
			const { faction, number } = game.card_play
			const card = data.cards[number]
			const zh = data.card_zh[card.name] || card.name
			res.prompt(`${FACTION_ZH[faction]}：将「${zh}」作为事件（E）或指挥点（C）使用？`)
			res.action("event")
			res.action("cp")
			res.action("cancel_usage")
		},
		event() {
			const { faction, number } = game.card_play
			// 宣布事件 → 从手牌取牌 → 响应机会（Hand of God 可取消）
			const hand = game.factions[faction].hand
			const i = hand.indexOf(number)
			if (i < 0) return
			hand.splice(i, 1)
			game.card_play = null
			game.flags_aux.impulse_played = true
			game.card_response = { type: "event", faction, number }
			game.state = "card_response"
			game.active = role_of(opposite_faction(faction))
			return
			const result = Engine.cards.play_event(game, faction, number)
			if (result.pending) {
				// 需要玩家选择 → event_choice
				game.state = "event_choice"
				return
			}
			// +卡且手牌未空 → 本阵营继续出牌；否则结束本 impulse（Java v()：手牌空自动结束）
			if (result.plus && game.factions[faction].hand.length) {
				game.state = "card_play"
			} else {
				finish_impulse(game)
			}
		},
		cp() {
			const { faction, number } = game.card_play
			// 仅事件卡（Sieze the Initiative）不可作 CP
			if (Engine.cards.only_event && Engine.cards.only_event[data.cards[number].name]) {
				return
			}
			// 宣布 CP → 从手牌取牌 → 响应机会
			const hand = game.factions[faction].hand
			const i = hand.indexOf(number)
			if (i < 0) return
			hand.splice(i, 1)
			game.card_play = null
			game.flags_aux.impulse_played = true
			game.card_response = { type: "cp", faction, number }
			game.state = "card_response"
			game.active = role_of(opposite_faction(faction))
		},
		cancel_usage() {
			game.card_play = null
			game.state = "card_play"
		},
	}

	function use_as_cp(game, faction, number) {
		const card = data.cards[number]
		// 从手牌取走，牌暂存 card_play；end_cp 时入弃牌堆
		const hand = game.factions[faction].hand
		const i = hand.indexOf(number)
		if (i < 0) return
		hand.splice(i, 1)
		game.flags_aux.impulse_played = true
		// 每张 CP 卡重置免费移动（Java CardPlay.p() 每张卡 1 次）
		game.flags_aux.free_move_used = false
		// 先发冲动：CP 值固定为 bonus cp
		const cp = game.flags_aux.bonus_faction ? game.flags_aux.bonus_cp : card.ops
		game.card_play = { faction, number, cp_left: cp, used: false }
		Engine.log(game, `${FACTION_ZH[faction]} 打出指挥点：${data.card_zh[card.name] || card.name}（${card.ops} CP）`)
		game.state = "cp_phase"
	}

	// ---------- 指挥点菜单 ----------
	states.cp_phase = {
		inactive: "等待对方使用指挥点",
		prompt(res) {
			const { faction, cp_left } = game.card_play
			res.prompt(`${FACTION_ZH[faction]}：指挥点剩余 ${cp_left}——选择行动`)
			res.action("move")
			if (sea_move_available(game, faction)) {
				res.action("sea_move")
			}
			if (Engine.combat.siege_targets(game, faction).length > 0) {
				res.action("siege")
			}
			if (flag_targets(game, faction).length > 0) {
				res.action("flag_duchy")
			}
			if (replacement_targets(game, faction).length > 0) {
				res.action("replacements")
			}
			if (change_targets(game, faction).length > 0) {
				res.action("make_change")
			}
			res.action("modify_armies")
			res.action("end_cp")
		},
		move() {
			const { faction, cp_left } = game.card_play
			game.movement = { faction, cp_left, piece: null, last_space: null }
			game.state = "move_select_piece"
		},
		sea_move() {
			const { faction } = game.card_play
			// 免费船运额度：Naval Support 1 支 / Admirality 2 支
			let free = 0
			if (game.flags_aux.naval_support) free = 1
			if (game.flags_aux.admirality) free = 2
			game.movement = { faction, cp_left: game.card_play.cp_left, piece: null, sea: { free, used: 0 } }
			game.state = "sea_pick"
		},
		siege() {
			game.state = "siege_select"
		},
		flag_duchy() {
			game.state = "flag_select"
		},
		replacements() {
			game.state = "replacement_select"
		},
		make_change() {
			game.state = "change_select"
		},
		modify_armies() {
			game.state = "modify_select_general"
		},
		end_cp() {
			const { faction, number } = game.card_play
			const card = data.cards[number]
			// 牌入弃牌堆；home 卡作 CP 打出后移除（Java 语义）
			game.deck.discard.push(number)
			if (card.flags.h) {
				game.deck.removed.push(number)
				game.deck.discard.pop()
			}
			if (card.name === "Palace Intrigue") delete game.events["Palace Intrigue"]
			if (card.name === "Italian Adventure") delete game.events["Italian Adventure"]
			const is_plus = !!card.flags.j
			game.card_play = null
			if (is_plus && game.factions[faction].hand.length) {
				game.state = "card_play"
			} else {
				finish_impulse(game)
			}
		},
	}

	// ---------- 弃牌换增援（选格放置） ----------
	states.discard_space = {
		inactive: "等待对方选择增援地点",
		prompt(res) {
			const { faction } = game.discard_pending
			const card = data.cards[game.discard_pending.number]
			res.prompt(`${FACTION_ZH[faction]}：弃「${data.card_zh[card.name] || card.name}」换 ${card.ops} SP——选择放置公国`)
			const side = Engine.turn.side_of(faction)
			for (const s of data.spaces) {
				if (!s || !s.name) continue
				if (game.control[s.id] !== side) continue
				if (game.sieges[s.id]) continue
				if (s.buildNation === faction || game.pieces.some((p) => p.space === s.id && p.faction === faction)) {
					res.space(s.id)
				}
			}
			res.action("cancel_discard")
		},
		space(sid) {
			const { faction, number } = game.discard_pending
			const hand = game.factions[faction].hand
			const i = hand.indexOf(number)
			if (i < 0) return
			const card = data.cards[number]
			hand.splice(i, 1)
			game.deck.discard.push(number)
			const placed = place_sp_to(game, faction, sid, card.ops)
			Engine.log(game, `${FACTION_ZH[faction]} 弃「${data.card_zh[card.name] || card.name}」在 ${data.space_zh[data.spaces[sid].name]} +${placed} SP`)
			game.discard_pending = null
			game.state = "card_play"
		},
		cancel_discard() {
			game.discard_pending = null
			game.state = "card_play"
		},
	}

	// ---------- 船运/两栖（Naval Support #103 / Admirality #93） ----------
	function sea_move_available(game, faction) {
		// 本方有部队在港口，且 Naval Support 在手/Admirality 在手或已激活
		if (game.flags_aux.naval_support || game.flags_aux.admirality) return true
		const hand = game.factions[faction].hand
		return hand.includes(data.card_name["Naval Support"]) || hand.includes(data.card_name["Admirality/Hearts of Oak"])
	}

	function port_spaces_with_units(game, faction) {
		const out = []
		for (const s of data.spaces) {
			if (!s || !s.name || s.economy === 0) continue
			if (game.pieces.some((p) => p.space === s.id && p.faction === faction)) out.push(s.id)
		}
		return out
	}

	// 船运：选择出发部队（港口格）
	states.sea_pick = {
		inactive: "等待对方选择船运部队",
		prompt(res) {
			const { faction } = game.movement
			res.prompt(`${FACTION_ZH[faction]}：选择要船运的部队（免费额度 ${game.movement.sea.free - game.movement.sea.used} 支）`)
			for (const sid of port_spaces_with_units(game, faction)) {
				res.space(sid)
			}
			res.action("end_sea")
		},
		space(sid) {
			game.movement.sea.from = sid
			game.state = "sea_target"
		},
		end_sea() {
			game.movement = null
			game.state = "cp_phase"
		},
	}

	// 船运：选目标港口（任一本方/空港口；敌控港口触发两栖战斗）
	states.sea_target = {
		inactive: "等待对方选择船运目标",
		prompt(res) {
			const { faction } = game.movement
			res.prompt(`${FACTION_ZH[faction]}：选择船运目标港口`)
			const side = Engine.turn.side_of(faction)
			for (const s of data.spaces) {
				if (!s || !s.name || s.economy === 0) continue
				if (s.id === game.movement.sea.from) continue
				res.space(s.id)
			}
			res.action("cancel_sea")
		},
		space(to) {
			const mv = game.movement
			const from = mv.sea.from
			const faction = mv.faction
			// 移动该格全部本方部队（免损耗）
			for (let i = 1; i < game.pieces.length; i++) {
				const p = game.pieces[i]
				if (p.space === from && p.faction === faction) p.space = to
			}
			mv.sea.used++
			Engine.log(game, `${FACTION_ZH[faction]} 船运：${data.space_zh[data.spaces[from].name]} → ${data.space_zh[data.spaces[to].name]}`)
			// 两栖突击：目标有敌军 → 战斗（攻方 = 登陆方）
			const enemy_side = Engine.turn.side_of(faction) === "f" ? "a" : "f"
			const has_enemy = game.pieces.some((p) => p.space === to && p.kind === "unit" && Engine.turn.side_of(p.faction) === enemy_side)
			if (has_enemy) {
				const def_p = game.pieces.find((p) => p.space === to && p.kind === "unit" && Engine.turn.side_of(p.faction) === enemy_side)
				game.movement = null // 船运后不继续陆地移动
				Engine.combat.start_battle(game, to, faction, def_p ? def_p.faction : null, null)
				game.combat.amphibious = true
				game.state = "battle"
				game.active = "Both"
				Engine.log(game, `⚔ 两栖突击：${FACTION_ZH[faction]} 登陆 ${data.space_zh[data.spaces[to].name]}！`)
				return
			}
			// 无敌军：继续船运或结束
			if (mv.sea.used >= mv.sea.free) {
				game.movement = null
				game.state = "cp_phase"
			} else {
				game.state = "sea_pick"
			}
		},
		cancel_sea() {
			game.state = "sea_pick"
		},
	}

	// ---------- 插旗（Flag Duchy，花 1 CP） ----------
	// 目标：非本方控制、未设防、无部队（有敌军的走战斗）
	function flag_targets(game, faction) {
		const side = Engine.turn.side_of(faction)
		const out = []
		for (const s of data.spaces) {
			if (!s.name || s.fortress) continue
			if (game.control[s.id] === side) continue
			if (game.sieges[s.id]) continue
			const has_units = game.pieces.some((p) => p.space === s.id && p.kind === "unit")
			if (has_units) continue
			out.push(s.id)
		}
		return out
	}

	states.flag_select = {
		inactive: "等待对方插旗",
		prompt(res) {
			const { faction, cp_left } = game.card_play
			res.prompt(`${FACTION_ZH[faction]}：选择插旗公国（剩余 ${cp_left} CP）`)
			for (const sid of flag_targets(game, faction)) {
				res.space(sid)
			}
			res.action("cancel_flag")
		},
		space(sid) {
			if (game.card_play.cp_left < 1) return
			game.card_play.cp_left--
			game.control[sid] = Engine.turn.side_of(game.card_play.faction)
			Engine.log(game, `${FACTION_ZH[game.card_play.faction]}在 ${data.space_zh[data.spaces[sid].name]} 插旗`)
			game.state = "cp_phase"
		},
		cancel_flag() {
			game.state = "cp_phase"
		},
	}

	// ---------- 替换/补强（Replacements：1 CP 换 1 SP） ----------
	function replacement_targets(game, faction) {
		const side = Engine.turn.side_of(faction)
		const out = []
		for (const s of data.spaces) {
			if (!s.name) continue
			if (game.control[s.id] !== side) continue
			if (game.sieges[s.id]) continue
			// 需有本方部队或为本方家乡
			const has_own = game.pieces.some((p) => p.space === s.id && p.faction === faction && p.kind === "unit")
			const is_home = s.buildNation === faction
			if (has_own || is_home) out.push(s.id)
		}
		return out
	}

	states.replacement_select = {
		inactive: "等待对方选择补强地点",
		prompt(res) {
			const { faction, cp_left } = game.card_play
			res.prompt(`${FACTION_ZH[faction]}：选择补强地点（1 CP = 1 SP，剩余 ${cp_left} CP）`)
			for (const sid of replacement_targets(game, faction)) {
				res.space(sid)
			}
			res.action("cancel_replacement")
		},
		space(sid) {
			if (game.card_play.cp_left < 1) return
			// 从力池放 1 SP
			const unit = game.pieces.find((p) => p.kind === "unit" && p.faction === game.card_play.faction && p.space === 0 && p.type === 1)
			if (!unit) return
			unit.space = sid
			game.card_play.cp_left--
			Engine.log(game, `${FACTION_ZH[game.card_play.faction]}在 ${data.space_zh[data.spaces[sid].name]} 补强 1 SP`)
			game.state = "cp_phase"
		},
		cancel_replacement() {
			game.state = "cp_phase"
		},
	}

	// ---------- 换零（Make Change：拆分力池单位） ----------
	function change_targets(game, faction) {
		return game.pieces.filter((p) => p.kind === "unit" && p.faction === faction && p.space === 0 && p.type >= 2)
	}

	states.change_select = {
		inactive: "等待对方换零",
		prompt(res) {
			const { faction } = game.card_play
			res.prompt(`${FACTION_ZH[faction]}：选择要拆分的单位（4→2+2、2→1+1）`)
			for (const p of change_targets(game, faction)) {
				res.action("split_unit", p.id)
			}
			res.action("cancel_change")
		},
		split_unit(pid) {
			const p = game.pieces[pid]
			if (!p || p.type < 2) return
			const half = p.type / 2
			// 原单位拆半，新增半个
			p.type = half
			p.sp = half
			Engine.setup.add_piece(game, {
				faction: p.faction,
				kind: "unit",
				type: half,
				name: unit_name_of(half),
				space: 0,
			})
			Engine.log(game, `${FACTION_ZH[p.faction]} 拆分 ${half * 2}SP 单位 → ${half}SP ×2`)
			game.state = "cp_phase"
		},
		cancel_change() {
			game.state = "cp_phase"
		},
	}

	function unit_name_of(type) {
		return type === 1 ? "步兵" : type === 2 ? "骑兵" : "炮兵"
	}

	// 弃牌换增援辅助：放 n SP 到空间
	function place_sp_to(game, faction, sid, n) {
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

	// ---------- 改编制（Modify Armies：将军编组/从属） ----------
	states.modify_select_general = {
		inactive: "等待对方选择将军",
		prompt(res) {
			const { faction } = game.card_play
			res.prompt(`${FACTION_ZH[faction]}：选择要编组的将军（Modify Armies）`)
			for (let i = 1; i < game.pieces.length; i++) {
				const p = game.pieces[i]
				if (p.kind === "general" && p.faction === faction && p.space > 0) {
					res.piece(p.id)
				}
			}
			res.action("cancel_modify")
		},
		piece(pid) {
			const p = game.pieces[pid]
			if (!p) return
			game.modify = { general: pid }
			game.state = "modify_select_unit"
		},
		cancel_modify() {
			game.state = "cp_phase"
		},
	}

	states.modify_select_unit = {
		inactive: "等待对方选择编组单位",
		prompt(res) {
			const { general } = game.modify
			const g = game.pieces[general]
			res.prompt(`选择 ${g.name} 麾下要编入/移出的单位（同格）`)
			for (let i = 1; i < game.pieces.length; i++) {
				const p = game.pieces[i]
				if (p.kind === "unit" && p.faction === g.faction && p.space === g.space) {
					res.piece(p.id)
				}
			}
			res.action("done_modify")
		},
		piece(pid) {
			const p = game.pieces[pid]
			if (!p) return
			const g = game.pieces[game.modify.general]
			if (p.army === g.id) {
				p.army = null
				Engine.log(game, `${p.name} 移出 ${g.name} 军团`)
			} else {
				p.army = g.id
				Engine.log(game, `${p.name} 编入 ${g.name} 军团`)
			}
			return game
		},
		done_modify() {
			game.modify = null
			game.state = "cp_phase"
		},
	}

	function opposite_faction(faction) {
		return faction === "FN" || faction === "FS" ? "BR" : "FN"
	}

	// ---------- 出牌响应（Hand of God 取消事件/CP） ----------
	states.card_response = {
		inactive: "等待对方响应",
		prompt(res) {
			const cr = game.card_response
			if (!cr) return
			const opp = opposite_faction(cr.faction)
			const hand = game.factions[opp].hand
			res.prompt(`${FACTION_ZH[opp]}：可打出「上帝之手」取消${cr.type === "event" ? "事件" : "指挥点"}使用`)
			if (hand.includes(data.card_name["The Hand of God"])) {
				res.action("respond_hand_of_god")
			}
			res.action("pass_response_card")
		},
		respond_hand_of_god() {
			const cr = game.card_response
			const opp = opposite_faction(cr.faction)
			const hand = game.factions[opp].hand
			const n = data.card_name["The Hand of God"]
			if (!hand.includes(n)) return
			hand.splice(hand.indexOf(n), 1)
			game.deck.discard.push(n)
			// 取消原卡：原卡弃掉，事件不执行，出牌方重新选牌（impulse 未消耗）
			game.deck.discard.push(cr.number)
			game.card_response = null
			game.flags_aux.impulse_played = false
			game.state = "card_play"
			Engine.log(game, `  上帝之手：取消 ${FACTION_ZH[cr.faction]} 的${cr.type === "event" ? "事件" : "指挥点"}！`)
		},
		pass_response_card() {
			const cr = game.card_response
			if (!cr) return
			game.card_response = null
			// 恢复出牌方 active，牌放回手牌按原流程执行
			game.active = role_of(cr.faction)
			game.factions[cr.faction].hand.push(cr.number)
			if (cr.type === "event") {
				const result = Engine.cards.play_event(game, cr.faction, cr.number)
				if (result.pending) {
					game.state = "event_choice"
					return
				}
				if (result.plus && game.factions[cr.faction].hand.length) {
					game.state = "card_play"
				} else {
					finish_impulse(game)
				}
			} else {
				use_as_cp(game, cr.faction, cr.number)
			}
		},
	}

	// ---------- 事件选择（event_choice：选格/选将/选卡/选项） ----------
	states.event_choice = {
		inactive: "等待对方选择事件目标",
		prompt(res) {
			const pending = game.event_pending
			if (!pending) {
				finish_impulse(game)
				return
			}
			const sel = Engine.cards.selects[pending.name]
			const zh = data.card_zh[pending.name] || pending.name
			const kind_zh = sel.kind === "space" ? "公国" : sel.kind === "piece" ? "将领" : sel.kind === "card" ? "卡牌" : "选项"
			res.prompt(`${FACTION_ZH[pending.faction]}：「${zh}」——选择${kind_zh}（还需 ${pending.left} 次）`)
			if (sel.kind === "space") {
				for (const s of data.spaces) {
					if (!s || !s.name) continue
					if (pending.done.includes(s.id)) continue
					if (!sel.filter || sel.filter(game, pending.faction, s.id)) {
						res.space(s.id)
					}
				}
			} else if (sel.kind === "piece") {
				for (let i = 1; i < game.pieces.length; i++) {
					if (pending.done.includes(i)) continue
					if (sel.filter && sel.filter(game, pending.faction, i)) {
						res.piece(i)
					}
				}
			} else if (sel.kind === "card") {
				for (let i = 1; i <= 110; i++) {
					if (pending.done.includes(i)) continue
					if (sel.filter && sel.filter(game, pending.faction, i)) {
						res.action("pick_card", i)
					}
				}
			} else if (sel.kind === "choice") {
				const opts = sel.options(game, pending.faction) || []
				for (const o of opts) {
					if (pending.done.includes(o)) continue
					res.action("pick_option", o)
				}
			}
		},
		space(sid) {
			const done = Engine.cards.event_select(game, sid)
			if (done) after_event_choice(game)
		},
		piece(pid) {
			const done = Engine.cards.event_select(game, pid)
			if (done) after_event_choice(game)
		},
		pick_card(number) {
			const done = Engine.cards.event_select(game, number)
			if (done) after_event_choice(game)
		},
		pick_option(opt) {
			const done = Engine.cards.event_select(game, opt)
			if (done) after_event_choice(game)
		},
	}

	// ---------- 拦截（MoveValidator 躲避/拦截应答循环） ----------
	// 拦截卡：无将按区间判定（03:460-464）
	const INTERCEPT_CARDS = {
		"The Scovell Ciphers": [1, 4], // #36
		"Call for Reinforcements": [1, 4], // #40
		"Another Day of Battle": [2, 4], // #11
		"Concentration of Forces": [2, 4], // #53（免损耗）
		"March to the Guns": [2, 4], // #108 法军
	}

	function intercept_faction(game, to) {
		const mover_side = Engine.turn.side_of(game.movement.faction)
		const enemy_side = mover_side === "f" ? "a" : "f"
		for (let i = 1; i < game.pieces.length; i++) {
			const p = game.pieces[i]
			if (p.space === to || p.kind !== "unit") continue
			if (Engine.turn.side_of(p.faction) !== enemy_side) continue
			// 拦截部队须与目标格相邻（space=0 力池棋子跳过）
			const psp = data.spaces[p.space]
			if (!psp) continue
			const adj = (psp.connections || []).some((c) => c.to === to)
			if (adj) return p.faction
		}
		return null
	}

	function intercept_available(game, faction, to) {
		const interceptor = intercept_faction(game, to)
		if (!interceptor) return false
		const hand = game.factions[interceptor].hand
		return hand.some((n) => INTERCEPT_CARDS[data.cards[n].name])
	}

	states.intercept_choice = {
		inactive: "等待对方拦截决定",
		prompt(res) {
			const it = game.intercept
			const interceptor = it.interceptor
			res.prompt(`${FACTION_ZH[interceptor]}：是否拦截（目标 ${data.space_zh[data.spaces[it.space].name]}）？`)
			const hand = game.factions[interceptor].hand
			for (const n of hand) {
				if (INTERCEPT_CARDS[data.cards[n].name]) {
					res.action("intercept", n)
				}
			}
			res.action("pass_intercept")
		},
		intercept(number) {
			const it = game.intercept
			const interceptor = it.interceptor
			const hand = game.factions[interceptor].hand
			const i = hand.indexOf(number)
			if (i < 0) return
			hand.splice(i, 1)
			game.deck.discard.push(number)
			// 拦截判定：1d6 在区间内成功；拦截方有将军 → +1
			const range = INTERCEPT_CARDS[data.cards[number].name] || [1, 6]
			const has_gen = game.pieces.some((p) => p.kind === "general" && p.faction === interceptor && p.space > 0)
			const roll = utils.roll_die(game, 6) + (has_gen ? 1 : 0)
			Engine.log(game, `${FACTION_ZH[interceptor]} 尝试拦截（骰 ${roll}，区间 ${range[0]}-${range[1]}）`)
			if (roll >= range[0] && roll <= range[1]) {
				// 拦截成功 → 移动方选择规避或迎战
				it.intercept_card = number
				game.state = "evade_choice"
				game.active = Engine.setup.role_of(it.mover)
			} else {
				Engine.log(game, "  拦截失败")
				game.intercept = null
				game.state = "move_select_space"
			}
		},
		pass_intercept() {
			game.intercept = null
			game.state = "move_select_space"
		},
	}

	states.evade_choice = {
		inactive: "等待对方决定规避",
		prompt(res) {
			res.prompt(`被拦截！选择规避（后撤）或迎战`)
			res.action("evade")
			res.action("stand_fight")
		},
		evade() {
			const it = game.intercept
			const roll = utils.roll_die(game, 6)
			if (roll >= 4) {
				// 规避成功：部队回起点，结束移动
				const mover = game.movement.piece
				const p = game.pieces[mover]
				const group = [p, ...Engine.movement.pieces_in_army(game, p)]
				for (const g of group) g.space = it.from
				Engine.log(game, `  规避成功（骰 ${roll}）：撤回 ${data.space_zh[data.spaces[it.from].name]}`)
				game.intercept = null
				game.state = "move_select_space"
			} else {
				// 规避失败：战斗（拦截方为攻方，+1 骰修正）
				Engine.log(game, `  规避失败（骰 ${roll}）——被迫应战`)
				start_intercept_battle(game, it, 1)
			}
		},
		stand_fight() {
			start_intercept_battle(game, game.intercept, 0)
		},
	}

	function start_intercept_battle(game, it, failed_evasion) {
		const mover_pcs = Engine.combat.pieces_in_space(game, it.space, it.mover)
		const def_faction = it.mover
		// 拦截方部队在邻格 → 战斗在移动目标格发生；拦截方为攻方
		Engine.combat.start_battle(game, it.space, it.interceptor, def_faction, null)
		if (failed_evasion) {
			Engine.combat.failed_evasion = true
		}
		game.intercept = null
		game.state = "battle"
		game.active = "Both"
		Engine.log(game, `⚔ 拦截战斗：${FACTION_ZH[it.interceptor]} 拦截 ${FACTION_ZH[it.mover]}！`)
	}

	// 事件选择完成后：+卡继续或结束本 impulse
	function after_event_choice(game) {
		const faction = game.event_pending ? game.event_pending.faction : null
		const plus = game.event_pending ? !!data.cards[game.event_pending.card].flags.j : false
		game.event_pending = null
		if (plus && faction && game.factions[faction].hand.length) {
			game.state = "card_play"
		} else {
			finish_impulse(game)
		}
	}

	// ---------- 移动 ----------
	states.move_select_piece = {
		inactive: "等待对方移动",
		prompt(res) {
			const { faction, cp_left } = game.movement
			res.prompt(`${FACTION_ZH[faction]}：选择要移动的棋子（剩余 ${cp_left} CP）`)
			const role = role_of(faction)
			const role_pieces = Engine.movement.movable_pieces(game, role)
			for (const p of role_pieces) {
				if (Engine.movement.legal_targets(game, p, cp_left).length > 0) {
					res.piece(p.id)
				}
			}
			res.action("end_move")
		},
		piece(pid) {
			const p = game.pieces[pid]
			if (!p) return
			game.movement.piece = pid
			game.movement.last_space = p.space
			game.state = "move_select_space"
		},
		end_move() {
			game.movement = null
			game.state = "cp_phase"
		},
	}

	states.move_select_space = {
		inactive: "等待对方选择移动目标",
		prompt(res) {
			const { faction, piece, cp_left } = game.movement
			const p = game.pieces[piece]
			if (!p) {
				// 棋子已失效（如船运战斗后）：结束移动
				res.prompt("移动已取消")
				res.action("end_move")
				return
			}
			const from = p.space
			const fromSp = data.spaces[from]
			const name = p.name || `${FACTION_ZH[faction]}部队`
			res.prompt(`${name}（${fromSp ? data.space_zh[fromSp.name] : "?"}）：选择移动目标（剩余 ${cp_left} CP）`)
			for (const to of Engine.movement.legal_targets(game, p, cp_left)) {
				res.space(to)
			}
			res.action("end_move")
		},
		space(to) {
			const { faction, piece } = game.movement
			const p = game.pieces[piece]
			const group = [p, ...Engine.movement.pieces_in_army(game, p)]
			const from = p.space
			const cost = Engine.movement.move_cost(game, group, from, to, Engine.movement.free_moves_left(game))
			if (cost > game.movement.cp_left) return
			const result = Engine.movement.execute_move(game, p, to, cost)
			game.movement.cp_left -= cost
			game.movement.last_space = to
			for (const l of result.logs) Engine.log(game, "  " + l)
			// 移动响应卡机会（Java MoveValidator：bI()!=null 时 Mud/Stragglers/Column Harassed 可打）
			// 对方（非移动方）手牌有移动响应卡 → 进入移动响应状态
			if (move_response_available(game, faction)) {
				game.move_response = { mover: faction, space: to, from }
				game.state = "move_response"
				game.active = opposite_role(faction)
				return
			}
			// 拦截机会：目标格邻接对方部队 且 对方有拦截卡
			if (!result.battle && intercept_available(game, faction, to)) {
				game.intercept = {
					space: to,
					mover: faction,
					interceptor: intercept_faction(game, to),
					from: from,
				}
				game.state = "intercept_choice"
				game.active = Engine.setup.role_of(intercept_faction(game, to))
				return
			}
			if (result.battle) {
				// 触发战斗（攻方 = 移动方阵营）
				Engine.combat.start_battle(game, to, faction, result.def_faction, result.edge_type)
				Engine.log(game, `⚔ 战斗：${FACTION_ZH[faction]} 进攻 ${FACTION_ZH[result.def_faction]}！`)
				game.state = "battle"
				game.active = "Both"
				return
			}
			// 同部队可继续移动（每格扣 CP）
			game.state = "move_select_space"
		},
		end_move() {
			game.movement = null
			game.state = "cp_phase"
		},
	}

	// 移动响应（Java MoveValidator：敌方在移动进入新格后打 Mud/Stragglers/Column Harassed）
	states.move_response = {
		inactive: "等待对方移动响应",
		prompt(res) {
			const mr = game.move_response
			if (!mr) return
			const factions = move_response_factions(game, mr.mover)
			res.prompt(`移动响应：可打 Mud / Stragglers / Column Harassed（目标 ${data.space_zh[data.spaces[mr.space].name]}）`)
			for (const f of factions) {
				const hand = game.factions[f].hand
				for (const n of hand) {
					if (MOVE_RESPONSE_CARDS.includes(data.cards[n].name)) {
						res.action("play_move_response", n)
					}
				}
			}
			res.action("pass_move_response")
		},
		play_move_response(number) {
			const mr = game.move_response
			if (!mr) return
			const card = data.cards[number]
			// 找出持卡阵营
			let owner = null
			for (const f of [S.BR, S.SP, S.FN, S.FS]) {
				if (game.factions[f].hand.includes(number)) owner = f
			}
			if (!owner) return
			const hand = game.factions[owner].hand
			const i = hand.indexOf(number)
			hand.splice(i, 1)
			game.deck.discard.push(number)
			const ctx = { space: mr.space, mover: mr.mover, move_response: true }
			const fn = Engine.cards.response_effects[card.name]
			if (fn) fn(game, owner, ctx)
			else Engine.log(game, `  ${FACTION_ZH[owner]}打出移动响应卡：${data.card_zh[card.name] || card.name}`)
			// 打完继续询问（可再打）
			return game
		},
		pass_move_response() {
			// 移动响应结束 → 继续拦截/战斗判定
			const mr = game.move_response
			if (!mr) return
			const { mover, space, from } = mr
			game.move_response = null
			// 重新判断拦截/战斗（execute_move 时可能因响应卡变化）
			const p = game.pieces[game.movement.piece]
			if (!p) {
				game.state = "move_select_space"
				game.active = role_of(mover)
				return
			}
			// 目标格有敌方部队 → 战斗
			const enemy = game.pieces.filter((q) => q && q.space === space && q.kind === "unit" && Engine.turn.side_of(q.faction) !== Engine.turn.side_of(mover))
			if (enemy.length) {
				Engine.combat.start_battle(game, space, mover, enemy[0].faction, null)
				Engine.log(game, `⚔ 战斗：${FACTION_ZH[mover]} 进攻 ${FACTION_ZH[enemy[0].faction]}！`)
				game.state = "battle"
				game.active = "Both"
				return
			}
			if (intercept_available(game, mover, space)) {
				game.intercept = {
					space,
					mover,
					interceptor: intercept_faction(game, space),
					from,
				}
				game.state = "intercept_choice"
				game.active = Engine.setup.role_of(intercept_faction(game, space))
				return
			}
			game.state = "move_select_space"
			game.active = role_of(mover)
		},
	}
}
