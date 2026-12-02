"use strict"

/**
 * map：地图查询辅助
 * control/flags 统一存阵营字符：'f'（法军）/ 'a'（同盟）/ ''（无）
 */

module.exports = function (Engine) {
	const { data, constants: S, utils } = Engine
	const exports = {}

	// 空间控制器：'f' / 'a' / ''
	function controller(game, sid) {
		return game.control[sid] || ""
	}

	// 空间内某玩家的棋子
	function pieces_in_space(game, sid, faction = null) {
		const out = []
		for (let i = 1; i < game.pieces.length; i++) {
			const p = game.pieces[i]
			if (p.space === sid && (!faction || p.faction === faction)) out.push(p)
		}
		return out
	}

	// 空间内某玩家的 SP 总和
	function sp_in_space(game, sid, faction = null) {
		let total = 0
		for (let i = 1; i < game.pieces.length; i++) {
			const p = game.pieces[i]
			if (p.space !== sid) continue
			if (faction && p.faction !== faction) continue
			total += p.kind === "unit" ? p.sp : 0
		}
		return total
	}

	// 空间内的将军（按玩家）
	function generals_in_space(game, sid, faction = null) {
		return pieces_in_space(game, sid, faction).filter((p) => p.kind === "general")
	}

	// 空间内是否有某玩家部队
	function has_units(game, sid, faction = null) {
		return sp_in_space(game, sid, faction) > 0
	}

	// 该空间归属玩家角色
	function role_of_space(game, sid) {
		return controller(game, sid) === "f" ? S.FRENCH : S.ALLIED
	}

	// 邻接地点（含边类型）
	function neighbors(game, sid) {
		return data.spaces[sid].connections || []
	}

	// 通过某边到邻接点是否有通行限制（山口封锁等，M3 细化）
	function passable(game, from, to) {
		const sp = data.spaces[from]
		if (!sp) return null
		const conn = (sp.connections || []).find((c) => c.to === to)
		return conn ? conn : null
	}

	// 某阵营控制的关键点（KEY）数
	function keys_controlled(game, sideChar) {
		let n = 0
		for (const s of data.spaces) {
			if (s.name && s.isKey && controller(game, s.id) === sideChar) n++
		}
		return n
	}

	// 具体阵营码控制的 KEY 数（按 buildNation 归属细分）
	function keys_controlled_by_faction(game, faction) {
		let n = 0
		const side = faction === "FN" || faction === "FS" ? "f" : "a"
		for (const s of data.spaces) {
			if (!s.name || !s.isKey) continue
			if (controller(game, s.id) !== side) continue
			// 钥匙归属：按 buildNation 或 nation 归入阵营
			if (s.buildNation === faction) n++
			else if (side === "f" && (s.buildNation === "FN" || s.buildNation === "FS")) n++
		}
		return n
	}

	// 马德里 id
	const MADRID = data.space_name["Madrid"]

	// 空间中文名
	function name_of(sid) {
		const s = data.spaces[sid]
		if (!s) return "?"
		return data.space_zh[s.name] || s.name
	}

	Object.assign(exports, {
		controller,
		pieces_in_space,
		sp_in_space,
		generals_in_space,
		has_units,
		role_of_space,
		neighbors,
		passable,
		keys_controlled,
		keys_controlled_by_faction,
		name_of,
		MADRID,
	})

	return exports
}
