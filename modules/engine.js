"use strict"

/**
 * Wellington 引擎聚合层（照 PUG modules/engine.js 模式）
 * Engine 持有 data/constants/utils + 各 system 工厂注入 + create_result 收集器
 */

const data = require("../data.js")
const constants = require("./core/constants.js")
const utils = require("./core/utils.js")

const Engine = {
	data,
	constants,
	utils,
}

// ---------- Result 收集器（状态机只调 res.xxx，不直接碰 view） ----------
Engine.create_result = function (game) {
	return {
		game,
		_prompt: null,
		_actions: null,
		_where: null,
		_pieces: null,
		logs: [],
		prompt(msg) {
			this._prompt = msg
			return this
		},
		log(msg) {
			this.logs.push(msg)
			game.log.push(msg)
			return this
		},
		action(name, arg) {
			if (!this._actions) this._actions = {}
			if (arg === undefined) this._actions[name] = 1
			else this._actions[name] = Array.isArray(this._actions[name]) ? this._actions[name].concat([arg]) : [arg]
			return this
		},
		space(id) {
			if (!this._where) this._where = []
			if (!this._where.includes(id)) this._where.push(id)
			return this
		},
		piece(p) {
			if (!this._pieces) this._pieces = []
			if (!this._pieces.includes(p)) this._pieces.push(p)
			return this
		},
		apply(view) {
			if (this._prompt !== null) view.prompt = this._prompt
			if (this._actions) view.actions = this._actions
			if (this._where) {
				view.where = this._where
				// HRC 范式：space/piece 也放入 view.actions（client.js send_action 校验）
				if (!view.actions) view.actions = {}
				view.actions.space = this._where
			}
			if (this._pieces) {
				view.pieces_options = this._pieces
				if (!view.actions) view.actions = {}
				view.actions.piece = this._pieces
			}
			return view
		},
	}
}

Engine.log = function (game, text) {
	game.log.push(text)
}

// ---------- system 注入 ----------
Engine.setup = require("./systems/setup.js")(Engine)
Engine.map = require("./systems/map.js")(Engine)
Engine.turn = require("./systems/turn.js")(Engine)
Engine.cards = require("./systems/cards.js")(Engine)
Engine.movement = require("./systems/movement.js")(Engine)
Engine.combat = require("./systems/combat.js")(Engine)

// ---------- states 注入 ----------
const states = {}
const state_modules = [
	require("./states/states_turn.js"),
	require("./states/states_action.js"),
	require("./states/states_combat.js"),
]
for (const m of state_modules) m.register(states, Engine)
Engine.states = states
Engine.state_modules = state_modules

module.exports = Engine
