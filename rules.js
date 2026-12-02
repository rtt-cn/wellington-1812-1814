"use strict"

/**
 * Wellington — RTT 模块接口（完全仿 HRC rules.js 范式 + PUG 双 active 约定）
 * 2 人局：French（FN+FS） vs Allied（BR+SP）
 *
 * active 约定（RTT 平台关键）：
 *   - active 绝不能为 null/"None"（server 的 is_nobody_active 会判定游戏结束并 FINISH_GAME）
 *   - 单方操作状态：active = 该方角色
 *   - 双方可操作状态（battle/响应/自动阶段推进）：active = "Both"（server is_multi_active 支持）
 *   - 仅 game_over 允许 active = "None"
 */

const Engine = require("./modules/engine.js")
const { data, constants: S, utils } = Engine

let game = null

// ---------- 接口 ----------
exports.roles = [S.FRENCH, S.ALLIED]
exports.scenarios = [S.SCENARIO_1812, S.SCENARIO_1813, S.SCENARIO_RANDOM]
exports.default_scenario = S.SCENARIO_1812

exports.setup = function (seed, scenario, options) {
	if (!scenario || !exports.scenarios.includes(scenario)) scenario = exports.default_scenario
	if (scenario === S.SCENARIO_RANDOM) {
		const r = utils.randint({ seed }, 2)
		scenario = r === 0 ? S.SCENARIO_1812 : S.SCENARIO_1813
	}
	game = Engine.setup.create_game(seed, scenario, options || {})
	return game
}

// ---------- 活动玩家判定（支持 "Both"/数组，PUG is_multi_active 语义） ----------
function is_active_player(active, player) {
	if (!active || active === "None") return true // 兜底：无人状态任何玩家可操作
	if (active === player) return true
	if (active === "Both") return true
	if (Array.isArray(active) && active.includes(player)) return true
	return false
}

exports.action = function (state, player, action, arg) {
	game = state
	if (game.state === "game_over") return game
	// 非当前玩家：忽略（undo 除外）
	if (!is_active_player(game.active, player) && action !== "undo") {
		game.log.push(`[忽略] ${player} 尝试在非本方回合执行 ${action}`)
		return game
	}
	// 参数归一化
	if (typeof arg === "string" && /^\d+$/.test(arg)) arg = Number(arg)
	// 注入 game 到各状态模块
	setGlobals(game)
	if (action === "undo") {
		doUndo(game, player)
		return game
	}
	const st = Engine.states[game.state]
	if (st && action in st) {
		st[action](arg, player)
	} else {
		game.log.push(`[无效动作] ${action} 在 ${game.state}`)
	}
	return game
}

exports.view = function (state, player) {
	game = state
	setGlobals(game)
	const view = {
		state: game.state,
		active: game.active,
		turn: game.turn,
		year: game.year,
		phase: game.phase || "",
		prompt: "",
		log: game.log,
		actions: null,
	}
	if (game.state === "game_over") {
		view.prompt = game.victory || "游戏结束"
		return view
	}
	// 地图状态
	view.control = { ...game.control }
	view.flags = { ...game.flags }
	view.pieces = game.pieces.slice(1)
	view.hasty_forts = [...(game.hasty_forts || [])]
	// 出牌上下文
	view.current_faction = game.impulse_ctx ? Engine.turn.SEAT_ORDER[game.impulse_ctx.index] : null
	view.impulse_no = game.impulse_ctx ? game.impulse_ctx.impulse_no : 0
	view.impulse_round = game.impulse_ctx ? game.impulse_ctx.round : 0
	// 玩家数据
	view.factions = {}
	view.hand_sizes = {}
	for (const f of [S.FN, S.FS, S.BR, S.SP]) {
		view.factions[f] = { resources: game.factions[f].resources, hand_size: game.factions[f].hand.length }
	}
	// 本方可见手牌
	if (player && game.players[player]) {
		view.hand = {}
		for (const f of Engine.setup.factions_of(player)) {
			view.hand[f] = game.factions[f].hand.map((n) => data.cards[n])
		}
	}
	view.deck_sizes = {
		main: game.deck.main.length,
		discard: game.deck.discard.length,
		removed: game.deck.removed.length,
	}
	view.events = Object.keys(game.events)
	view.result = game.result
	// 战斗/围攻信息（前端战斗面板用；纯数据）
	view.combat = game.combat
	// choose_usage 当前卡（前端 q 标志确认用）
	view.card_play = game.card_play
	view.sieges = { ...(game.sieges || {}) }

	// 当前状态 prompt + actions
	const st = Engine.states[game.state]
	if (st) {
		const res = Engine.create_result(game)
		if (game.active !== player && game.active !== "Both" && st.inactive) {
			res.prompt(typeof st.inactive === "string" ? st.inactive : st.inactive)
		} else if (st.prompt) {
			st.prompt(res, player)
		}
		res.apply(view)
		// undo 可用（HRC 范式：仅本方回合的行动中状态可撤销）
		const UNDOABLE_STATES = [
			"card_play", "choose_usage", "cp_phase",
			"move_select_piece", "move_select_space", "move_response",
			"flag_select", "replacement_select", "change_select",
			"modify_select_general", "modify_select_unit",
			"battle", "battle_response", "cb_choice", "cb_discard", "hg_choice", "hg_discard", "another_day_intercept",
			"siege_select", "siege_round",
		]
		if (game.undo.length && is_active_player(game.active, player) && UNDOABLE_STATES.includes(game.state)) {
			if (!view.actions) view.actions = {}
			view.actions.undo = 1
		}
	} else {
		view.prompt = `未知状态: ${game.state}`
	}
	return view
}

// ---------- query ----------
exports.query = function (state, player, q, params) {
	game = state
	if (q === "cards") {
		return data.cards.filter((c) => c && c.name).map((c) => ({
			number: c.number,
			name: c.name,
			zh: data.card_zh[c.name] || c.name,
			ops: c.ops,
			flags: c.flags,
		}))
	}
	if (q === "spaces") {
		return data.spaces.filter((s) => s && s.name).map((s) => ({
			id: s.id,
			name: s.name,
			zh: data.space_zh[s.name] || s.name,
			x: s.x,
			y: s.y,
			fortress: s.fortress,
			isKey: s.isKey,
		}))
	}
	return null
}

// ---------- resign / finish ----------
exports.resign = function (state, player) {
	game = state
	const winner = player === S.FRENCH ? S.ALLIED : S.FRENCH
	game.state = "game_over"
	game.active = "None"
	game.result = winner
	game.victory = `${winner === S.FRENCH ? "法军" : "盟军"}获胜（${player === S.FRENCH ? "法军" : "盟军"}认输）`
	game.game_over = true
	return game
}

exports.finish = function (state, result, message) {
	game = state
	game.state = "game_over"
	game.active = "None"
	game.result = result
	game.victory = message || (result === S.FRENCH ? "法军获胜" : "盟军获胜")
	game.game_over = true
	game.log.push("")
	game.log.push(message || "")
	return game
}

// ---------- 内部 ----------
function setGlobals(game) {
	for (const m of Engine.state_modules) m.set_globals(game)
}

function doUndo(game, player) {
	if (!game.undo.length) {
		game.log.push("无可撤销的步骤")
		return
	}
	const entry = game.undo[game.undo.length - 1]
	game.undo.pop()
	const save = JSON.parse(entry.state)
	const logLen = entry.log_len
	const undoStack = game.undo
	Object.keys(game).forEach((k) => delete game[k])
	Object.assign(game, save)
	game.undo = undoStack
	game.log.length = Math.min(logLen, game.log.length)
	game.log.push("** 已撤销 **")
}
