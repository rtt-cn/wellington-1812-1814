"use strict"

/**
 * movement：移动（MoveValidator，analysis/03-战斗机制.md §7）
 * - CP 费用 r()（03:428-440）：非平地(边 r/z/p)按 SP 计；平地+终点本方+免费移动 → 0；其余按 SP
 * - 损耗 o()（03:442-450）：山口双边非本方 / 敌境间移动 → 按 SP 掷骰，6 算损失；法军+Naval Support 豁免
 * - 拦截/规避：基础规则下拦截需卡牌授予（M6/M7 实现），本模块只留钩子
 */

module.exports = function (Engine) {
	const { data, constants: S, utils } = Engine
	const exports = {}

	// 边类型：r/z/p 为非平地（渡口 c 视为平地）
	const NON_FLAT = { r: true, z: true, p: true }

	// 起点↔终点连接（无向）
	function edge_between(from, to) {
		return (data.spaces[from].connections || []).find((c) => c.to === to) || null
	}

	function is_flat(from, to) {
		const e = edge_between(from, to)
		return !e || !NON_FLAT[e.type]
	}

	// 部队 SP 总和
	function sp_of(pieces) {
		return pieces.reduce((a, p) => a + (p.kind === "unit" ? p.sp : 0), 0)
	}

	// ---------- CP 费用（r()） ----------
	// pieces: 被移动棋子列表；from/to: 空间 id；free_moves: 本卡剩余免费移动
	function move_cost(game, pieces, from, to, free_moves) {
		const sp = sp_of(pieces)
		const generals = pieces.filter((p) => p.kind === "general")
		const side = pieces[0] ? Engine.turn.side_of(pieces[0].faction) : null
		const dest_friendly = side && Engine.map.controller(game, to) === side

		let cost
		if (!is_flat(from, to)) {
			cost = sp // 跨河/山口/rough：按 SP 计
		} else if (!dest_friendly || free_moves <= 0) {
			cost = sp // 平地但终点非本方 / 免费移动用完
		} else {
			cost = 0 // 平地 + 终点本方 + 有免费移动
		}
		// 带将军军团：费用 = 麾下单位数 + 1（03 §7.2：cost = f.H().size() + 1）
		if (generals.length) {
			const sub_units = pieces.filter((p) => p.kind === "unit").length
			cost = sub_units + 1
		}
		// Column Harassed（#45）：每进入 1 公国多花 1 CP
		if (game.flags_aux.column_harassed) {
			cost += 1
		}
		// Scum of the Earth（#82）：该军团移动 CP 加倍
		if (game.flags_aux.scum_earth && pieces.some((p) => Engine.turn.side_of(p.faction) !== Engine.turn.side_of(game.flags_aux.scum_earth))) {
			cost *= 2
		}
		return cost
	}

	// ---------- 损耗（o()） ----------
	// 返回 {dice, logs}
	function attrition_for(game, pieces, from, to) {
		const sp = sp_of(pieces)
		const faction = pieces[0].faction
		const side = Engine.turn.side_of(faction)
		const edge = edge_between(from, to)
		const logs = []
		let dice = 0

		// 1. 山口双边非本方：pass 边 + 起点本方 + 终点非本方
		if (edge && edge.type === "p" && Engine.map.controller(game, from) === side && Engine.map.controller(game, to) !== side) {
			dice += sp
			logs.push("山口非双边本方：按 SP 掷损耗骰")
		}
		// 2. 进入 5+ 公国：混淆死分支，本版本不触发
		// 3. 敌境间移动：终点非本方控制 且 起点非本方
		if (Engine.map.controller(game, to) !== side && Engine.map.controller(game, from) !== side) {
			dice += sp
			logs.push("敌境间移动：按 SP 掷损耗骰")
		}
		// 4. 掉队（Stragglers #41）：每进入 1 公国受 1 次损耗
		if (game.flags_aux.stragglers) {
			dice += sp
			logs.push("掉队者：按 SP 掷损耗骰")
		}
		// 5. 法军 + Naval Support 豁免（#103）
		if (side === "f" && game.flags_aux.naval_support) {
			dice = 0
			logs.push("法军海军支援豁免损耗")
		}
		// 6. Pontoon Trains（#100）：法军过河免损耗
		if (edge && edge.type === "r" && game.flags_aux.pontoon && side === "f") {
			dice = 0
			logs.push("浮桥队：过河免损耗")
		}
		// 7. Chasseurs & Hussars（#102）：游击/损耗减半（含移动损耗）
		if (game.flags_aux.chasseurs) {
			dice = Math.floor((dice + 1) / 2)
			logs.push("猎骑兵与骠骑兵：损耗减半")
		}
		return { dice, logs }
	}

	// 掷损耗骰：每骰 6 算 1 损失（通用扣损函数）；返回 {losses, rolls}
	function roll_attrition(game, dice) {
		if (dice <= 0) return { losses: 0, rolls: [] }
		const rolls = []
		let losses = 0
		for (let i = 0; i < dice; i++) {
			const r = utils.roll_die(game, 6)
			rolls.push(r)
			if (r === 6) losses++
		}
		return { losses, rolls }
	}

	// ---------- 合法性（v()） ----------
	function can_move(game, piece) {
		if (piece.kind === "unit" && piece.army) return false // 从属单位随军团移动
		// 已交战/已进敌要塞（本 impulse）→ 禁移（标记 game.flags_aux.battled）
		if (game.flags_aux.battled && game.flags_aux.battled.includes(piece.id)) return false
		return true
	}

	// 可移动棋子（某玩家）
	function movable_pieces(game, role) {
		const out = []
		for (let i = 1; i < game.pieces.length; i++) {
			const p = game.pieces[i]
			if (!p.space) continue
			if (p.kind === "general" && Engine.setup.role_of(p.faction) === role) {
				out.push(p)
			}
		}
		return out
	}

	// ---------- 合法目标空间（w() 简化） ----------
	function legal_targets(game, piece, cp_left) {
		const from = piece.space
		const fromSp = data.spaces[from]
		if (!fromSp) return [] // 棋子已移除（space=0）
		const side = Engine.turn.side_of(piece.faction)
		const out = []
		for (const conn of fromSp.connections || []) {
			const to = conn.to
			// 山口被堵（#9 Passes Blocked）/ 河无本方浮桥（#10 Bridges Washed Away）
			if (game.flags_aux.passes_blocked && conn.type === "p") continue
			if (game.flags_aux.bridges_blocked && conn.type === "r") continue
			// Thunder overrun：该格部队本 impulse 不得离开（#81）
			if (game.flags_aux.overrun_space === from) continue
			// Mud（#3）：泥泞标记格部队不得离开；本冲动部队不得再移动
			if ((game.mud_markers || []).includes(from)) continue
			if (game.flags_aux.mud && game.flags_aux.mud_faction === piece.faction && game.flags_aux.mud_used) continue
			const group = [piece, ...pieces_in_army(game, piece)]
			const cost = move_cost(game, group, from, to, free_moves_left(game))
			if (cost <= cp_left) out.push(to)
		}
		return out
	}

	function pieces_in_army(game, general) {
		const out = []
		for (let i = 1; i < game.pieces.length; i++) {
			const p = game.pieces[i]
			if (p.kind === "unit" && p.army === general.id && p.space === general.space) out.push(p)
		}
		return out
	}

	function free_moves_left(game) {
		// 每张 CP 卡 1 次免费移动（Java CardPlay.p()）；已用则 0
		return game.flags_aux.free_move_used ? 0 : 1
	}

	// ---------- 执行移动 ----------
	// 返回 {cost, losses, logs, battle: 目标有敌方部队, edge_type}
	function execute_move(game, piece, to, cost) {
		const logs = []
		const from = piece.space
		const edge = edge_between(from, to)
		const group = [piece, ...pieces_in_army(game, piece)]
		// 损耗
		const at = attrition_for(game, group, from, to)
		const roll = roll_attrition(game, at.dice)
		if (roll.losses > 0) {
			apply_losses(game, group, roll.losses)
			logs.push(`损耗：${at.dice} 骰 ${roll.rolls.join(",")} → ${roll.losses} 损失`)
		}
		// 移动
		for (const p of group) p.space = to
		logs.push(`${piece.name || "部队"} 移动到 ${data.space_zh[data.spaces[to].name] || data.spaces[to].name}`)
		// 免费移动已用
		if (cost === 0) game.flags_aux.free_move_used = true
		// 敌方部队存在 → 战斗（攻方 = 移动方）
		const enemy = pieces_of_side_in_space(game, to, Engine.turn.side_of(piece.faction) === "f" ? "a" : "f")
		return {
			cost,
			losses: roll.losses,
			logs,
			battle: enemy.length > 0,
			def_faction: enemy.length ? enemy[0].faction : null,
			edge_type: edge ? edge.type : null,
		}
	}

	function pieces_of_side_in_space(game, sid, side) {
		const out = []
		for (let i = 1; i < game.pieces.length; i++) {
			const p = game.pieces[i]
			if (p.space === sid && Engine.turn.side_of(p.faction) === side) out.push(p)
		}
		return out
	}

	// 扣损失：优先单位（1/2/4 SP），不足则将军阵亡/受伤
	function apply_losses(game, group, n) {
		let remaining = n
		const units = group.filter((p) => p.kind === "unit")
		for (const u of units) {
			if (remaining <= 0) break
			remaining -= u.sp
			u.space = 0 // 回力池
		}
		if (remaining > 0) {
			const gens = group.filter((p) => p.kind === "general")
			for (const g of gens) {
				if (remaining <= 0) break
				remaining--
				Engine.log(game, `将军 ${g.name} 在损耗中阵亡`)
				g.space = 0
			}
		}
	}

	Object.assign(exports, {
		edge_between,
		is_flat,
		sp_of,
		move_cost,
		attrition_for,
		roll_attrition,
		can_move,
		movable_pieces,
		legal_targets,
		pieces_in_army,
		free_moves_left,
		execute_move,
	})

	return exports
}
