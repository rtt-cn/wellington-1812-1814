"use strict"

/**
 * states_turn：回合状态机
 * turn_start → start_of_year（发牌）→ impulse_phase(card_play)
 * → attrition → guerilla → resource_balancing → conquest → peace_check
 * → interphase（VP/增援/重发牌）→ cleanup（年份++）→ 终局检查
 */

exports.register = function (states, Engine) {
	const { data, constants: S, utils } = Engine
	let game = null
	exports.set_globals = (g) => (game = g)

	const FACTION_ZH = { FN: "北法", FS: "南法", BR: "英国", SP: "西班牙" }

	states.turn_start = {
		inactive: "等待开局",
		prompt(res) {
			res.prompt(`开局：${game.scenario}，起始年 ${game.year}`)
			res.action("start_game")
		},
		start_game() {
			Engine.turn.begin_year(game)
			game.state = "start_of_year"
			game.active = "Both"
			return game
		},
	}

	// ---------- 年初（cS()：洗牌+发牌） ----------
	states.start_of_year = {
		inactive: "年初",
		prompt(res) {
			res.prompt(`第 ${game.turn} 回合（${game.year} 年）开始，已发牌`)
			for (const f of Engine.turn.SEAT_ORDER) {
				res.prompt(`  ${FACTION_ZH[f]}：${game.factions[f].hand.length} 张手牌`)
			}
			if (game.turn === 1) {
				res.action("mulligan")
			}
			res.action("begin_impulse")
		},
		// Q()：Mulligan——保留第 1 张，弃其余重抽（Java：选 1 张留弃牌堆顶）
		mulligan() {
			let total = 0
			for (const f of Engine.turn.SEAT_ORDER) {
				const hand = game.factions[f].hand
				if (hand.length <= 1) continue
				const keep = hand[0]
				const rest = hand.slice(1)
				game.deck.discard.push(...rest)
				hand.length = 0
				hand.push(keep)
				// 重抽 n-1（抽空自动洗弃牌）
				for (let i = 0; i < rest.length; i++) {
					const c = Engine.cards.draw_main(game)
					if (c !== undefined) hand.push(c)
				}
				total += rest.length
			}
			Engine.log(game, `Mulligan：重抽 ${total} 张牌`)
			return game
		},
		begin_impulse() {
			const r = Engine.turn.start_impulse(game)
			if (r.preempt) {
				// 1812 抢出：询问手牌最多者
				game.flags_aux.preempt_pending = r.preempt
				game.state = "preempt_choice"
				game.active = Engine.setup.role_of(r.preempt)
				return game
			}
			if (r.done) {
				game.state = "attrition"
				game.active = "Both"
			} else {
				game.state = "card_play"
				game.active = Engine.setup.role_of(r.faction)
			}
			return game
		},
	}

	// ---------- 1812 抢出 ----------
	states.preempt_choice = {
		inactive: "等待对方抢出决定",
		prompt(res) {
			const f = game.flags_aux.preempt_pending
			res.prompt(`${FACTION_ZH[f]}（手牌最多）：是否抢出先发冲动？`)
			res.action("preempt")
			res.action("pass_preempt")
		},
		preempt() {
			const f = game.flags_aux.preempt_pending
			game.flags_aux.preempt_faction = f
			delete game.flags_aux.preempt_pending
			game.state = "card_play"
			game.active = Engine.setup.role_of(f)
			Engine.log(game, `${FACTION_ZH[f]} 抢出！`)
		},
		pass_preempt() {
			delete game.flags_aux.preempt_pending
			const r = Engine.turn.next_impulse(game)
			game.state = "card_play"
			game.active = Engine.setup.role_of(r.faction)
		},
	}

	// ---------- 损耗（ck()） ----------
	states.attrition = {
		inactive: "损耗阶段",
		prompt(res) {
			res.prompt("损耗阶段——每个敌方控制省内的部队掷损耗骰")
			res.action("roll_attrition")
		},
		roll_attrition() {
			Engine.turn.attrition_phase(game)
			game.state = "guerilla"
			game.active = "Both"
			return game
		},
	}

	// ---------- 游击（cy()：条件触发） ----------
	states.guerilla = {
		inactive: "游击阶段",
		prompt(res) {
			res.prompt("游击阶段")
			res.action("continue")
		},
		continue() {
			Engine.turn.guerilla_phase(game)
			game.state = "resource_balancing"
			game.active = "Both"
			return game
		},
	}

	// ---------- 资源压顶（cO()） ----------
	states.resource_balancing = {
		inactive: "资源压顶",
		prompt(res) {
			res.prompt("资源压顶：资源超过 5 的阵营压到 5")
			res.action("continue")
		},
		continue() {
			if (Engine.turn.resource_balancing(game)) Engine.log(game, "有阵营资源被压到 5")
			game.state = "conquest"
			game.active = "Both"
			return game
		},
	}

	// ---------- 征服（co()） ----------
	states.conquest = {
		inactive: "征服阶段",
		prompt(res) {
			res.prompt("征服阶段：钥匙检查与马德里政治征服")
			res.action("continue")
		},
		continue() {
			const r = Engine.turn.conquest_phase(game)
			if (r.end) {
				game.state = "game_over"
				game.active = "Both"
				game.game_over = true
				game.result = r.end === "f" ? S.FRENCH : S.ALLIED
				game.victory = `${r.end === "f" ? "法军" : "盟军"}获胜：${r.reason}`
				Engine.log(game, r.reason)
				return game
			}
			game.state = "peace_check"
			game.active = "Both"
			return game
		},
	}

	// ---------- 和平检查（cG()/cH()） ----------
	states.peace_check = {
		inactive: "和平检查",
		prompt(res) {
			res.prompt("和平检查")
			res.action("continue")
		},
		continue() {
			const r = Engine.turn.peace_check(game)
			if (r.end) {
				game.state = "game_over"
				game.active = "Both"
				game.game_over = true
				// 终局计分
				const fin = Engine.turn.final_scoring(game)
				game.result = fin.winner_role
				game.victory = `${fin.winner_role === S.FRENCH ? "法军" : "盟军"}获胜（终局计分）`
				for (const line of fin.report) Engine.log(game, line)
				Engine.log(game, r.reason)
				return game
			}
			game.state = "interphase"
			game.active = "Both"
			return game
		},
	}

	// ---------- Interphase（cA()：VP → 增援授予 → 重发牌） ----------
	states.interphase = {
		inactive: "年中休整",
		prompt(res) {
			res.prompt("年中休整：结算 VP 与增援")
			res.action("continue")
		},
		continue() {
			game.phase = "interphase"
			// 事件清理（Java ct()：回合末临时事件移除）
			delete game.events["Atrocity"] // 本回合战斗 +1 骰，回合末弃
			delete game.flags_aux.royalist_dissent // 每个法方完成 1 行动轮后 Rem
			delete game.flags_aux.nationalist_uprising
			delete game.flags_aux.atrocity
			Engine.turn.interphase_vp(game)
			// 增援掷骰
			game.reinforcements = Engine.turn.reinforcement_rolls(game)
			game.reinforce_index = 0
			game.state = "reinforcement_phase"
			game.active = "Both"
			return game
		},
	}

	// ---------- 增援阶段（e(int)：Build/Deploy/End，M5 简化） ----------
	states.reinforcement_phase = {
		inactive: "等待对方增援",
		prompt(res) {
			const r = game.reinforcements[game.reinforce_index]
			if (!r) {
				res.prompt("增援阶段结束")
				res.action("finish_reinforcements")
				return
			}
			// 负 CP：移除部队（Java U()：n2<0 时移除 |n2| CP 部队）
			if (r.cp < 0 && !r.removed_done) {
				r.removed_done = true
				let remaining = -r.cp
				const removed = []
				for (let i = 1; i < game.pieces.length && remaining > 0; i++) {
					const p = game.pieces[i]
					if (p.space > 0 && p.faction === r.faction && p.kind === "unit") {
						remaining -= p.sp
						p.space = 0
						removed.push(p.sp)
					}
				}
				if (remaining > 0) {
					for (let i = 1; i < game.pieces.length && remaining > 0; i++) {
						const p = game.pieces[i]
						if (p.space > 0 && p.faction === r.faction && p.kind === "general") {
							remaining--
							p.space = 0
							removed.push(1)
						}
					}
				}
				Engine.log(game, `${FACTION_ZH[r.faction]} 增援不足：移除 ${-r.cp} CP 部队（${removed.join("+")} SP）`)
			}
			// 单方操作：active = 当前阵营对应玩家
			game.active = Engine.setup.role_of(r.faction)
			res.prompt(`${FACTION_ZH[r.faction]}：${r.cp >= 0 ? `获得 ${r.cp} CP 增援` : "增援不足（已移除部队）"}`)
			res.action("build_unit", 1)
			res.action("build_unit", 2)
			res.action("build_unit", 4)
			res.action("deploy_general")
			if (game.regroup.length) {
				res.action("regroup_units")
			}
			res.action("end_faction_reinforcements")
		},
		build_unit(type) {
			const r = game.reinforcements[game.reinforce_index]
			if (!r) return
			game.build = { faction: r.faction, cp: r.cp, type }
			game.active = Engine.setup.role_of(r.faction)
			game.state = "build_select_space"
		},
		regroup_units() {
			const r = game.reinforcements[game.reinforce_index]
			game.build = { faction: r.faction, cp: r.cp, type: 0 }
			game.state = "regroup_select"
		},
		deploy_general() {
			const r = game.reinforcements[game.reinforce_index]
			if (!r) return
			game.build = { faction: r.faction, cp: r.cp, type: 0 }
			game.active = Engine.setup.role_of(r.faction)
			game.state = "deploy_select_general"
		},
		end_faction_reinforcements() {
			game.reinforce_index++
			return game
		},
		finish_reinforcements() {
			// 独立部署阶段（cr()：指挥官部署）→ 重发牌
			game.deploy_phase = { index: 0, order: ["Allied", "French"] }
			game.state = "deploy_phase"
			game.active = "Allied"
			return game
		},
	}

	// ---------- 部署阶段（cr()，01:422-437） ----------
	states.deploy_phase = {
		inactive: "等待对方部署",
		prompt(res) {
			const dp = game.deploy_phase
			if (!dp) return
			const role = dp.order[dp.index]
			res.prompt(`${role === "Allied" ? "盟军" : "法军"}：部署阶段——可部署力池中的指挥官`)
			// 可部署的指挥官（力池中）
			const factions = Engine.setup.factions_of(role)
			let any = false
			for (let i = 1; i < game.pieces.length; i++) {
				const p = game.pieces[i]
				if (p.kind === "general" && p.space === 0 && factions.includes(p.faction)) {
					res.piece(i)
					any = true
				}
			}
			if (any) res.action("deploy_commander")
			res.action("end_deploy")
		},
		deploy_commander() {
			// 让玩家选力池将军（与 deploy_select_general 类似）
			game.state = "deploy_select_general"
		},
		piece(pid) {
			const p = game.pieces[pid]
			if (!p || p.kind !== "general" || p.space !== 0) return
			const role = game.deploy_phase.order[game.deploy_phase.index]
			const factions = Engine.setup.factions_of(role)
			if (!factions.includes(p.faction)) return
			game.build = { faction: p.faction, general: pid }
			game.state = "deploy_select_space"
		},
		end_deploy() {
			const dp = game.deploy_phase
			dp.index++
			if (dp.index >= dp.order.length) {
				// 部署完成 → 重发牌 → 年份++
				game.deploy_phase = null
				Engine.turn.redeal(game)
				game.state = "cleanup"
				game.active = "Both"
			} else {
				game.active = dp.order[dp.index]
			}
			return game
		},
	}

	// 建造地点选择
	states.build_select_space = {
		inactive: "等待对方选择建造地点",
		prompt(res) {
			const { faction, cp, type } = game.build
			res.prompt(`${FACTION_ZH[faction]}：选择放置 ${type === 1 ? "步兵" : type === 2 ? "骑兵" : "炮兵"}（剩余 ${cp} CP）`)
			const side = Engine.turn.side_of(faction)
			for (const s of data.spaces) {
				if (!s.name) continue
				if (s.buildNation !== faction) continue // 建造归属阵营
				if (game.control[s.id] !== side) continue // 本方控制
				if (game.sieges[s.id]) continue
				if (type > cp) continue
				res.space(s.id)
			}
			res.action("cancel_build")
		},
		space(sid) {
			const { faction, cp, type } = game.build
			if (type > cp) return
			// 从力池取单位
			const unit = game.pieces.find((p) => p.kind === "unit" && p.faction === faction && p.space === 0 && p.type === type)
			if (!unit) return
			unit.space = sid
			game.build.cp -= type
			game.reinforcements[game.reinforce_index].cp = game.build.cp
			Engine.log(game, `${FACTION_ZH[faction]}在 ${data.space_zh[data.spaces[sid].name]} 建造 ${type === 1 ? "步兵" : type === 2 ? "骑兵" : "炮兵"}`)
			// 继续建造或结束
			if (game.build.cp < 1) {
				game.build = null
				game.reinforce_index++
				game.state = "reinforcement_phase"
			} else {
				game.state = "build_select_space"
			}
		},
		cancel_build() {
			game.build = null
			game.state = "reinforcement_phase"
		},
	}

	// Regroup 重组（从 Regroup Box 放回本方控制格，1 CP/单位）
	states.regroup_select = {
		inactive: "等待对方重组",
		prompt(res) {
			const { faction } = game.build
			res.prompt(`${FACTION_ZH[faction]}：选择要从 Regroup Box 重组的单位`)
			for (const pid of game.regroup) {
				const p = game.pieces[pid]
				if (p && p.faction === faction) {
					res.piece(pid)
				}
			}
			res.action("cancel_regroup")
		},
		piece(pid) {
			const p = game.pieces[pid]
			if (!p) return
			game.build.general = pid
			game.build.regroup = true
			game.state = "regroup_space"
		},
		cancel_regroup() {
			game.build = null
			game.state = "reinforcement_phase"
		},
	}

	states.regroup_space = {
		inactive: "等待对方选择重组地点",
		prompt(res) {
			const { faction, general } = game.build
			res.prompt(`选择 ${game.pieces[general].name} 的重组地点`)
			const side = Engine.turn.side_of(faction)
			for (const s of data.spaces) {
				if (!s || !s.name) continue
				if (game.control[s.id] !== side) continue
				if (game.sieges[s.id]) continue
				res.space(s.id)
			}
			res.action("cancel_regroup")
		},
		space(sid) {
			const { general } = game.build
			game.pieces[general].space = sid
			game.regroup = game.regroup.filter((x) => x !== general)
			Engine.log(game, `${game.pieces[general].name} 从 Regroup 重组到 ${data.space_zh[data.spaces[sid].name]}`)
			game.build = null
			game.state = "reinforcement_phase"
		},
		cancel_regroup() {
			game.build = null
			game.state = "reinforcement_phase"
		},
	}

	// 将军部署
	states.deploy_select_general = {
		inactive: "等待对方选择将军",
		prompt(res) {
			const { faction } = game.build
			res.prompt(`${FACTION_ZH[faction]}：选择要部署的将军`)
			for (let i = 1; i < game.pieces.length; i++) {
				const p = game.pieces[i]
				if (p.kind === "general" && p.faction === faction && p.space === 0) {
					res.piece(p.id)
				}
			}
			res.action("cancel_deploy")
		},
		piece(pid) {
			const p = game.pieces[pid]
			if (!p) return
			game.build.general = pid
			game.state = "deploy_select_space"
		},
		cancel_deploy() {
			game.build = null
			game.state = game.deploy_phase ? "deploy_phase" : "reinforcement_phase"
		},
	}

	states.deploy_select_space = {
		inactive: "等待对方选择部署地点",
		prompt(res) {
			const { faction, general } = game.build
			res.prompt(`选择 ${game.pieces[general].name} 的部署地点`)
			const side = Engine.turn.side_of(faction)
			for (const s of data.spaces) {
				if (!s.name) continue
				if (s.buildNation !== faction) continue
				if (game.control[s.id] !== side) continue
				if (game.sieges[s.id]) continue
				res.space(s.id)
			}
			res.action("cancel_deploy")
		},
		space(sid) {
			const { faction, general } = game.build
			game.pieces[general].space = sid
			Engine.log(game, `${game.pieces[general].name} 部署到 ${data.space_zh[data.spaces[sid].name]}`)
			game.build = null
			if (game.deploy_phase) {
				game.state = "deploy_phase"
			} else {
				game.reinforce_index++
				game.state = "reinforcement_phase"
			}
		},
		cancel_deploy() {
			game.build = null
			game.state = game.deploy_phase ? "deploy_phase" : "reinforcement_phase"
		},
	}

	// ---------- cleanup：年份++，1814 末 → 终局 ----------
	states.cleanup = {
		inactive: "年末清理",
		prompt(res) {
			res.prompt("年末清理")
			res.action("continue")
		},
		continue() {
			game.phase = "cleanup"
			if (game.year >= 1814) {
				const fin = Engine.turn.final_scoring(game)
				game.state = "game_over"
				game.active = "Both"
				game.game_over = true
				game.result = fin.winner_role
				game.victory = `${fin.winner_role === S.FRENCH ? "法军" : "盟军"}获胜（终局计分）`
				for (const line of fin.report) Engine.log(game, line)
				return game
			}
			game.year++
			Engine.turn.begin_year(game)
			game.state = "start_of_year"
			game.active = "Both"
			return game
		},
	}

	states.game_over = {
		inactive: "游戏结束",
		prompt(res) {
			res.prompt(game.victory || "游戏结束")
		},
	}
}
