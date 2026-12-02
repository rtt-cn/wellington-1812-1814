"use strict"

/**
 * setup：create_game / normalize_game / 初始部署
 * 建模（2 人局，4 阵营数据层）：
 *   game.players.France = 控制 FN+FS，game.players.Allied = 控制 BR+SP
 *   每家阵营各有：手牌 hand / 家卡堆 home_deck / 资源 resources / 力池 pieces
 *   全局 pieces 数组：{id, faction, kind: unit|general, type, name, space, army}
 */

module.exports = function (Engine) {
	const { data, constants: S, utils } = Engine
	const exports = {}

	// 空间 id / 卡号 查找
	const space_id = data.space_name
	const card_no = data.card_name

	// 阵营码 → 玩家角色
	function role_of(faction) {
		return faction === S.FN || faction === S.FS ? S.FRENCH : S.ALLIED
	}
	// 玩家角色 → 阵营码列表
	function factions_of(role) {
		return role === S.FRENCH ? [S.FN, S.FS] : [S.BR, S.SP]
	}
	// deployment.json 阵营键（阵营码 → 键名）
	const FACTION_DEP = { BR: "Britain", FN: "ArmeeDuNord", FS: "ArmeeDuSud", SP: "Spain" }

	function create_empty_game(seed, scenario, options = {}) {
		const year = scenario === S.SCENARIO_1813 ? 1813 : 1812
		const game = {
			seed,
			scenario,
			options: { ...options },
			log: [],
			undo: [],
			state: "turn_start",
			active: "None",
			turn: 0, // 回合计数（1 = 1812）
			year, // 当前年份
			impulse: 0, // 本回合 impulse 号
			impulse_round: 0, // 第几轮 impulse
			game_over: false,
			result: null,
			victory: null,
			// 玩家（房间角色）
			players: {
				[S.FRENCH]: { resources: 0, vp: 0 },
				[S.ALLIED]: { resources: 0, vp: 0 },
			},
			// 4 阵营
			factions: {
				[S.FN]: { resources: 0, hand: [], rebuilt: [] },
				[S.FS]: { resources: 0, hand: [], rebuilt: [] },
				[S.BR]: { resources: 0, hand: [], rebuilt: [] },
				[S.SP]: { resources: 0, hand: [], rebuilt: [] },
			},
			// 家卡堆（Java bC：SP/BR/FR 三堆；FN+FS 共享 FR 堆）
			home_decks: { BR: [], SP: [], FR: [] },
			// 单位与将军（id 从 1 起）
			pieces: [{}],
			next_piece_id: 1,
			// 地图状态：control/flags 均为 空间id → 阵营码（无控制 = ""）
			control: {},
			flags: {},
			hasty_forts: [],
			sieges: {}, // 空间id → {besieger: 阵营码, rounds: n}
			// 牌堆
			deck: { main: [], discard: [], removed: [] },
			// 事件注册表 {卡名: 打出方阵营码}
			events: {},
			// 瞬态（状态机用）
			card_play: null,
			movement: null,
			combat: null,
			flags_aux: {},
			mud_markers: [],
			regroup: [], // Regroup Box（重组区）
		}
		return game
	}

	// ---------- 初始部署（deployment.json） ----------
	function setup_deployment(game) {
		const dep = data.deployment
		const yr = String(game.year)
		const control = game.control

		for (const faction of [S.BR, S.FN, S.FS, S.SP]) {
			const d = dep[FACTION_DEP[faction]] && dep[FACTION_DEP[faction]][yr]
			if (!d) continue

			// 将军部署
			for (const [gname, sp] of d.generals) {
				const gd = data.generals.find((g) => g.name === gname)
				if (!gd) throw new Error("未知将军: " + gname)
				add_piece(game, {
					faction,
					kind: "general",
					name: gname,
					combat: gd.combat,
					command: gd.command,
					space: space_id[sp] || 0,
				})
			}

			// 单位部署（每个元组 = 1 个单位）
			for (const [sp, type] of d.units) {
				add_piece(game, { faction, kind: "unit", type, name: unit_name(type), space: space_id[sp] || 0 })
			}

			// 1813 初始插旗（control 数组标的是具体阵营键，旗标统一存 'f'/'a'）
			for (const [sp] of d.control || []) {
				control[space_id[sp]] = faction === S.FN || faction === S.FS ? "f" : "a"
			}
		}

		// 初始控制：地点 buildNation/control 默认（MapData 初始控制）
		for (const s of data.spaces) {
			if (!s.name) continue
			if (control[s.id] === undefined) {
				const c = s.control
				// 初始控制阵营 → 阵营字符（'f'/'a'）；无旗则 ""
				control[s.id] = c === S.FN || c === S.FS ? "f" : c === S.BR || c === S.SP ? "a" : ""
			}
		}

		// 力池剩余：总量 - 部署量
		for (const faction of [S.BR, S.FN, S.FS, S.SP]) {
			const pool = data.faction_pools[faction]
			const dep_units = (dep[FACTION_DEP[faction]] && dep[FACTION_DEP[faction]][yr] && dep[FACTION_DEP[faction]][yr].units) || []
			const used = { 1: 0, 2: 0, 4: 0 }
			for (const [, type] of dep_units) used[type] = (used[type] || 0) + 1
			for (const type of [1, 2, 4]) {
				const remain = (pool[type] || 0) - (used[type] || 0)
				for (let i = 0; i < remain; i++) {
					add_piece(game, { faction, kind: "unit", type, name: unit_name(type), space: 0 })
				}
			}
		}

		// 开局资源（04 文档 04:296）
		const start_res = {
			[S.BR]: game.year === 1812 ? 1 : 3,
			[S.FN]: game.year === 1812 ? 2 : 1,
			[S.FS]: game.year === 1812 ? 1 : 0,
			[S.SP]: 1,
		}
		for (const f of [S.BR, S.FN, S.FS, S.SP]) {
			game.factions[f].resources = start_res[f]
		}
	}

	function unit_name(type) {
		return type === 1 ? "步兵" : type === 2 ? "骑兵" : "炮兵"
	}

	function add_piece(game, piece) {
		piece.id = game.next_piece_id++
		if (piece.kind === "general" && piece.army === undefined) piece.army = null
		if (piece.kind === "unit") {
			piece.army = null
			piece.sp = piece.type // SP 面值 = 类型码
		}
		piece.status = "" // 空 / "disrupted" / 其他
		game.pieces.push(piece)
		return piece
	}

	// ---------- 家卡堆（BR #93-98 / SP #87-92 / FR #99-110，FN+FS 共享 FR） ----------
	function setup_deck(game) {
		const main = []
		for (let n = 1; n <= 86; n++) main.push(n)
		game.deck.main = main
		game.home_decks = {
			BR: [93, 94, 95, 96, 97, 98],
			SP: [87, 88, 89, 90, 91, 92],
			FR: [99, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110],
		}
	}

	function create_game(seed, scenario, options) {
		const game = create_empty_game(seed, scenario, options)
		game.deck = { main: [], discard: [], removed: [] }
		setup_deck(game)
		setup_deployment(game)
		game.state = "turn_start"
		// active 不能为 null/"None"（RTT 平台 is_nobody_active 会 FINISH_GAME）；
		// 开局/自动阶段用 "Both"（双方可推进），单方操作状态由各自 states 设置
		game.active = "Both"
		return game
	}

	// ---------- 原地补默认字段（HRC normalize 范式：不深拷贝，DB 恢复兼容） ----------
	function normalize_game(game) {
		if (!game) return game
		if (!game.players) game.players = {
			[S.FRENCH]: { resources: 0, vp: 0 },
			[S.ALLIED]: { resources: 0, vp: 0 },
		}
		if (!game.factions) {
			game.factions = {}
			for (const f of [S.FN, S.FS, S.BR, S.SP]) {
				game.factions[f] = { resources: 0, hand: [], rebuilt: [] }
			}
		}
		if (!game.home_decks) game.home_decks = { BR: [], SP: [], FR: [] }
		if (!game.control) game.control = {}
		if (!game.flags) game.flags = {}
		if (!game.hasty_forts) game.hasty_forts = []
		if (!game.sieges) game.sieges = {}
		if (!game.deck) game.deck = { main: [], discard: [], removed: [] }
		if (!game.events) game.events = {}
		if (!game.flags_aux) game.flags_aux = {}
		return game
	}

	Object.assign(exports, {
		create_game,
		normalize_game,
		role_of,
		factions_of,
		add_piece,
		space_id,
		card_no,
	})

	return exports
}
