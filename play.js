"use strict"

/**
 * Wellington 前端（PUG/HRC 范式完整版）
 * - 地图：wellmap.jpg 底图 + SVG（空间/连线/控制/部队/围城/仓促堡垒/目标高亮/可选棋子）
 * - 手牌：卡牌面板 + 右键/点击弹出菜单（打出/事件/指挥点/弃牌换增援）+ 悬停放大预览
 * - 侧栏：阵营资源/手牌数 + 日志流（client.js）
 * - tooltip：空间完整信息
 * 坐标：像素 × 0.4 → 1360×879
 */

const { spaces, cards, space_zh, card_zh } = data

// 边颜色（按类型）
const EDGE_COLOR = { c: "#8a7a5a", r: "#4d7fd6", z: "#7a6a5a", p: "#a08050" }

// 空间几何缓存
const pts = {}
for (const s of spaces) {
	if (!s || !s.name) continue
	pts[s.id] = { x: s.x * 0.4, y: s.y * 0.4 }
}
// Portsmouth 偏移 +100
if (pts[data.space_name["Portsmouth"]]) {
	pts[data.space_name["Portsmouth"]].x += 100
	pts[data.space_name["Portsmouth"]].y += 100
}

const FACTION_ZH = { FN: "北法", FS: "南法", BR: "英国", SP: "西班牙" }
let focused_space = null
let popup_card = null
let edge_el = {}
let auto_enter_done = false

function on_update() {
	// 无对局上下文（直接打开 play.html）：自动查找房间 / 显示引导
	if (!view || !view.state) {
		if (!auto_enter_done) {
			auto_enter_done = true
			auto_enter_game()
		}
		update_map()
		return
	}
	update_turn_info()
	update_map()
	update_cards()
	update_actions()
	update_battle_panel()
	hide_card_popup()
	hide_card_preview()
}

// ---------- 顶栏信息（年份/回合/阶段 + 阵营资源/手牌数，渲染进 #turn_info） ----------
// ---------- 动作按钮（HRC renderActions 范式） ----------
const ACTION_LABELS = {
	start_game: "开始游戏",
	mulligan: "Mulligan 重抽",
	begin_impulse: "开始冲动阶段",
	end_impulse: "结束冲动",
	spend_resource: "花1资源抽卡",
	end_cp: "结束指挥点",
	move: "移动",
	sea_move: "船运",
	siege: "围攻",
	flag_duchy: "插旗",
	replacements: "补强",
	make_change: "换零",
	modify_armies: "改编制",
	event: "♟ 事件（E）",
	cp: "⚑ 指挥点（C）",
	cancel_usage: "取消",
	pass_response_card: "不响应",
	respond_hand_of_god: "🃏 上帝之手！",
	roll: "掷骰",
	resolve: "结算战斗",
	skip_battle_cards: "跳过",
	pass_response: "不响应",
	cb_dice: "⚔ +2 战斗骰",
	cb_discard: "🗑 弃敌军战斗卡",
	cb_pick: "弃此卡",
	cb_discard_none: "无卡可弃（返回）",
	hg_dice: "🎲 +3 战斗骰",
	hg_discard: "🗑 弃敌军战斗卡",
	hg_pick: "弃此卡",
	end_another_day: "结束截击",
	play_move_response: "打出",
	pass_move_response: "不响应",
	pass_intercept: "不拦截",
	intercept: "拦截",
	evade: "规避后撤",
	stand_fight: "迎战",
	end_move: "结束移动",
	cancel_siege: "取消",
	siege_roll: "围攻掷骰",
	siege_abandon: "放弃围攻",
	siege_done: "结算围城",
	skip_siege_cards: "跳过",
	end_faction_reinforcements: "结束本家增援",
	finish_reinforcements: "完成增援",
	deploy_commander: "部署指挥官",
	end_deploy: "结束部署",
	preempt: "⚡ 抢出！",
	pass_preempt: "不抢出",
	continue: "继续",
	roll_attrition: "掷损耗骰",
	confirm_forced_loss: "确认强打完成",
	cancel_build: "取消",
	cancel_flag: "取消",
	cancel_replacement: "取消",
	cancel_change: "取消",
	cancel_modify: "取消",
	cancel_deploy: "取消",
	cancel_discard: "取消",
	cancel_sea: "取消",
	end_sea: "结束船运",
	undo: "↩ 撤销",
}

const OPTION_LABELS = { FN: "北法", FS: "南法", BR: "英国", SP: "西班牙" }

function update_actions() {
	const box = document.getElementById("actions")
	if (!box) return
	box.replaceChildren()
	if (!view || !view.actions) return
	for (const [act, arg] of Object.entries(view.actions)) {
		if (Array.isArray(arg)) {
			// 选项类（pick_option）渲染为按钮；其余带参数动作由手牌/地图交互处理
			if (act === "pick_option") {
				for (const v of arg) {
					action_button_with_argument("pick_option", v, OPTION_LABELS[v] || String(v))
				}
			} else if (act === "cb_pick" || act === "hg_pick") {
				// 弃敌军战斗卡：列出敌军已打出的卡
				for (const n of arg) {
					const c = data.cards[n]
					action_button_with_argument(act, n, `🗑 ${card_zh[c.name] || c.name}`)
				}
			}
			continue
		}
		if (act === "event" && view.card_play) {
			// q 标志：帮助敌方的事件需确认（Java "Are you sure..."）
			const card = data.cards[view.card_play.number]
			if (card && card.q) {
				const myFactions = Object.keys(view.hand || {})
				const mySide = myFactions.includes("FN") || myFactions.includes("FS") ? "French" : "Allied"
				const cardSide = card.q === "a" ? "Allied" : "French"
				if (cardSide !== mySide) {
					confirm_action_button("event", ACTION_LABELS.event || "事件", "该事件帮助对方！确定打出吗？")
					continue
				}
			}
		}
		const label = ACTION_LABELS[act] || act
		action_button(act, label)
	}
}

const PHASE_ZH = {
	start_of_year: "年初", impulse_phase: "冲动阶段", attrition: "损耗阶段",
	guerilla: "游击阶段", resource_balancing: "资源压顶", conquest: "征服阶段",
	peace_check: "和平检查", interphase: "年中休整", cleanup: "年末清理",
}
function update_turn_info() {
	const el = document.getElementById("turn_info")
	if (!view) return
	let parts = []
	if (view.year) parts.push(`${view.year} 年`)
	if (view.turn) parts.push(`第 ${view.turn} 回合`)
	if (view.phase) parts.push(PHASE_ZH[view.phase] || view.phase)
	if (view.impulse_no) parts.push(`冲动 ${view.impulse_no}`)
	let html = parts.join(" · ")
	// 阵营信息
	if (view.factions) {
		html += "<br>"
		const order = [["BR", "英国"], ["FN", "北法"], ["FS", "南法"], ["SP", "西班牙"]]
		const row = []
		for (const [code, zh] of order) {
			const f = view.factions[code]
			if (!f) continue
			const current = view.current_faction === code
			row.push(`${zh}💰${f.resources}🂠${f.hand_size}${current ? "▶" : ""}`)
		}
		html += row.join("  ")
	}
	if (view.current_faction) html += `<br>轮到：${FACTION_ZH[view.current_faction]}`
	el.innerHTML = html
}

// ---------- 地图 ----------
function update_map() {
	const mapel = document.getElementById("map_svg")
	if (!mapel) return
	const NS = "http://www.w3.org/2000/svg"
	mapel.innerHTML = ""

	// 连线（data-from/data-to 供悬停联动）
	edge_el = {}
	for (const e of data.edges) {
		const a = pts[data.space_name[e.from]]
		const b = pts[data.space_name[e.to]]
		if (!a || !b) continue
		const line = document.createElementNS(NS, "line")
		line.setAttribute("x1", a.x)
		line.setAttribute("y1", a.y)
		line.setAttribute("x2", b.x)
		line.setAttribute("y2", b.y)
		line.setAttribute("stroke", EDGE_COLOR[e.type] || "#888")
		line.setAttribute("stroke-width", e.type === "z" ? 1.5 : 2)
		line.setAttribute("class", "edge " + e.type)
		line.setAttribute("data-from", data.space_name[e.from])
		line.setAttribute("data-to", data.space_name[e.to])
		mapel.appendChild(line)
		edge_el[Math.min(data.space_name[e.from], data.space_name[e.to]) + "-" + Math.max(data.space_name[e.from], data.space_name[e.to])] = line
	}

	// 空间点
	for (const s of spaces) {
		if (!s || !s.name) continue
		const p = pts[s.id]
		if (!p) continue
		const is_target = view.where && view.where.includes(s.id)
		const g = document.createElementNS(NS, "g")
		g.setAttribute("class", "space" + (is_target ? " target" : ""))
		g.setAttribute("data-id", s.id)
		g.addEventListener("click", (evt) => on_space_click(evt, s.id))
		g.addEventListener("mouseenter", (evt) => {
			show_space_tooltip(s.id, evt)
			highlight_edges(s.id)
		})
		g.addEventListener("mouseleave", () => {
			hide_space_tooltip()
			unhighlight_edges()
		})

		// 点（控制色 + KEY/要塞）
		const circle = document.createElementNS(NS, "circle")
		circle.setAttribute("cx", p.x)
		circle.setAttribute("cy", p.y)
		circle.setAttribute("r", s.fortress > 0 ? 9 : s.isKey ? 7 : 5)
		let cls = s.isKey ? "key" : "plain"
		const ctrl = view.control ? view.control[s.id] : ""
		if (ctrl === "f") cls += " ctrl-f"
		if (ctrl === "a") cls += " ctrl-a"
		if (s.fortress > 0) cls += " fortress"
		circle.setAttribute("class", cls)
		g.appendChild(circle)
		// KEY：金色五角星标记
		if (s.isKey) {
			const star = document.createElementNS(NS, "polygon")
			const pts5 = []
			for (let i = 0; i < 10; i++) {
				const ang = -Math.PI / 2 + i * Math.PI / 5
				const r = i % 2 === 0 ? 12 : 5
				pts5.push((p.x + r * Math.cos(ang)).toFixed(1) + "," + (p.y + r * Math.sin(ang)).toFixed(1))
			}
			star.setAttribute("points", pts5.join(" "))
			star.setAttribute("class", "key-star")
			g.appendChild(star)
		}
		// 要塞：棕色方块标记
		if (s.fortress > 0) {
			const fort = document.createElementNS(NS, "rect")
			fort.setAttribute("x", p.x + 9)
			fort.setAttribute("y", p.y - 13)
			fort.setAttribute("width", 14)
			fort.setAttribute("height", 14)
			fort.setAttribute("class", "fort-mark")
			g.appendChild(fort)
			const fn = document.createElementNS(NS, "text")
			fn.setAttribute("x", p.x + 16)
			fn.setAttribute("y", p.y - 2)
			fn.setAttribute("class", "fort-num")
			fn.textContent = s.fortress
			g.appendChild(fn)
		}

		// 围城标记
		if (view.sieges && view.sieges[s.id]) {
			const si = document.createElementNS(NS, "text")
			si.setAttribute("x", p.x + 10)
			si.setAttribute("y", p.y - 6)
			si.setAttribute("class", "siege-mark")
			si.textContent = "⚔"
			g.appendChild(si)
		}
		// 仓促堡垒标记
		if (view.hasty_forts && view.hasty_forts.includes(s.id)) {
			const hf = document.createElementNS(NS, "text")
			hf.setAttribute("x", p.x - 12)
			hf.setAttribute("y", p.y - 6)
			hf.setAttribute("class", "hasty-mark")
			hf.textContent = "H"
			g.appendChild(hf)
		}

		// 名称
		const text = document.createElementNS(NS, "text")
		text.setAttribute("x", p.x)
		text.setAttribute("y", p.y - 12)
		text.setAttribute("class", "space-name")
		text.textContent = space_zh[s.name] || s.name
		g.appendChild(text)

		// 部队算子（兵棋式色块棋子：法蓝/盟红 + 白字将军名与 SP）
		const pieces = (view.pieces || []).filter((p) => p.space === s.id)
		if (pieces.length) {
			const gens = pieces.filter((p) => p.kind === "general")
			const units = pieces.filter((p) => p.kind === "unit")
			const sp = units.reduce((a, p) => a + p.sp, 0)
			const side = gens.length ? (gens[0].faction === "FN" || gens[0].faction === "FS" ? "f" : "a") : units.length ? (units[0].faction === "FN" || units[0].faction === "FS" ? "f" : "a") : ""
			const fill = side === "f" ? "#4a7ad8" : "#d85a5a"
			const stroke = side === "f" ? "#1e3a6e" : "#7a2020"
			let yoff = 15
			for (const gen of gens) {
				const selectable = view.pieces_options && view.pieces_options.includes(gen.id)
				// 色块棋子（含评级徽标 战斗/指挥）
				const rect = document.createElementNS(NS, "rect")
				rect.setAttribute("x", p.x - 40)
				rect.setAttribute("y", p.y + yoff - 11)
				rect.setAttribute("width", 80)
				rect.setAttribute("height", 16)
				rect.setAttribute("rx", 3)
				rect.setAttribute("fill", fill)
				rect.setAttribute("stroke", stroke)
				rect.setAttribute("stroke-width", 1)
				g.appendChild(rect)
				const pt = document.createElementNS(NS, "text")
				pt.setAttribute("x", p.x - 4)
				pt.setAttribute("y", p.y + yoff + 1)
				pt.setAttribute("class", "army-label" + (selectable ? " selectable" : ""))
				pt.textContent = gen.name
				if (gen.combat !== undefined || gen.command !== undefined) {
					const rt = document.createElementNS(NS, "text")
					rt.setAttribute("x", p.x + 30)
					rt.setAttribute("y", p.y + yoff + 1)
					rt.setAttribute("class", "rating-label")
					rt.textContent = `${gen.combat || 0}/${gen.command || 0}`
					g.appendChild(rt)
				}
				if (selectable) {
					pt.addEventListener("click", (evt) => {
						evt.stopPropagation()
						send_action("piece", gen.id)
					})
					rect.addEventListener("click", (evt) => {
						evt.stopPropagation()
						send_action("piece", gen.id)
					})
				}
				g.appendChild(pt)
				yoff += 17
			}
			if (sp > 0 || units.length) {
				// SP 色块棋子
				const rect = document.createElementNS(NS, "rect")
				rect.setAttribute("x", p.x - 22)
				rect.setAttribute("y", p.y + yoff - 11)
				rect.setAttribute("width", 44)
				rect.setAttribute("height", 16)
				rect.setAttribute("rx", 3)
				rect.setAttribute("fill", fill)
				rect.setAttribute("stroke", stroke)
				rect.setAttribute("stroke-width", 1)
				g.appendChild(rect)
				const pt = document.createElementNS(NS, "text")
				pt.setAttribute("x", p.x)
				pt.setAttribute("y", p.y + yoff + 1)
				pt.setAttribute("class", "army-label")
				pt.textContent = `${sp}`
				g.appendChild(pt)
			}
		}

		mapel.appendChild(g)
	}

	// 聚焦空间高亮
	if (focused_space) {
		const p = pts[focused_space]
		if (p) {
			const ring = document.createElementNS(NS, "circle")
			ring.setAttribute("cx", p.x)
			ring.setAttribute("cy", p.y)
			ring.setAttribute("r", 14)
			ring.setAttribute("class", "focus-ring")
			mapel.appendChild(ring)
		}
	}
}

// 悬停：高亮该空间的所有连接线
function highlight_edges(sid) {
	for (const key of Object.keys(edge_el)) {
		edge_el[key].classList.remove("hovered")
	}
	const conns = data.spaces[sid] ? data.spaces[sid].connections || [] : []
	for (const c of conns) {
		const key = Math.min(sid, c.to) + "-" + Math.max(sid, c.to)
		if (edge_el[key]) edge_el[key].classList.add("hovered")
	}
}
function unhighlight_edges() {
	for (const key of Object.keys(edge_el)) {
		edge_el[key].classList.remove("hovered")
	}
}

// ---------- 空间 tooltip ----------
function show_space_tooltip(sid, evt) {
	const s = spaces[sid]
	if (!s) return
	let el = document.getElementById("space_tooltip")
	if (!el) {
		el = document.createElement("div")
		el.id = "space_tooltip"
		document.body.appendChild(el)
	}
	// 跟随鼠标
	if (evt) {
		el.style.left = Math.min(evt.clientX + 14, window.innerWidth - 270) + "px"
		el.style.top = Math.min(evt.clientY + 16, window.innerHeight - 140) + "px"
	}
	const ctrl = view.control ? view.control[sid] : ""
	const pieces = (view.pieces || []).filter((p) => p.space === sid)
	const gens = pieces.filter((p) => p.kind === "general")
	const units = pieces.filter((p) => p.kind === "unit")
	const sp = units.reduce((a, p) => a + p.sp, 0)
	let html = `<b>${space_zh[s.name] || s.name}</b> <span class="tt-en">(${s.name})</span>`
	html += `<br>控制：${ctrl === "f" ? "<span class='tt-f'>法军</span>" : ctrl === "a" ? "<span class='tt-a'>盟军</span>" : "无"}`
	if (s.isKey) html += " · <b>KEY</b>"
	if (s.fortress > 0) html += ` · 要塞 <b>${s.fortress}</b>`
	if (s.economy !== 0) html += ` · 经济${s.economy > 0 ? "+" : ""}${s.economy}`
	if (view.sieges && view.sieges[sid]) html += ` · <span class="tt-siege">⚔ 围城中</span>`
	if (view.hasty_forts && view.hasty_forts.includes(sid)) html += ` · <span class="tt-hasty">H 仓促堡垒</span>`
	if (gens.length) html += `<br>将军：${gens.map((p) => `${p.name}<span class="tt-rate">(${p.combat}/${p.command})</span>`).join("、")}`
	if (sp > 0) html += `<br>兵力：<b>${sp} SP</b>`
	el.innerHTML = html
	el.hidden = false
}

function hide_space_tooltip() {
	const el = document.getElementById("space_tooltip")
	if (el) el.hidden = true
}

function on_space_click(evt, sid) {
	// 移动目标/事件目标选择
	if (view && view.where && view.where.includes(sid)) {
		send_action("space", sid)
		return
	}
	focused_space = focused_space === sid ? null : sid
	update_map()
}

// 卡名（中文）→ 卡号（日志预览用）
const zh_to_num = {}
for (const c of data.cards) {
	if (c && c.name) zh_to_num[data.card_zh[c.name]] = c.number
}

// ---------- 手牌 ----------
function update_cards() {
	const el = document.getElementById("hand")
	// 牌堆信息
	const di = document.getElementById("deck-info")
	if (di && view && view.deck_sizes) {
		di.textContent = `（主牌堆 ${view.deck_sizes.main} · 弃牌 ${view.deck_sizes.discard} · 移除 ${view.deck_sizes.removed}）`
	}
	if (!view || !view.hand) {
		el.innerHTML = ""
		return
	}
	let html = ""
	let anyCard = false
	for (const [faction, list] of Object.entries(view.hand)) {
		if (list.length) anyCard = true
		const is_current = view.current_faction === faction
		html += `<div class="hand-faction ${is_current ? "current" : ""}">${FACTION_ZH[faction]}${is_current ? " ▶" : ""}</div>`
		for (const c of list) {
			const cur = view.current_faction === faction ? " current" : ""
			const side = faction === "FN" || faction === "FS" ? " side-f" : " side-a"
			// 可点击：出牌阶段（本阵营）/ 战斗响应（本侧）/ 移动响应（敌方）/ 战斗卡阶段
			let clickable = false
			if (view.state === "card_play") {
				clickable = view.current_faction === faction
			} else if (view.state === "battle_response" && view.actions && view.actions.response_card) {
				const list2 = Array.isArray(view.actions.response_card) ? view.actions.response_card : [view.actions.response_card]
				clickable = list2.includes(c.number)
			} else if (view.state === "move_response" && view.actions && view.actions.play_move_response) {
				const list2 = Array.isArray(view.actions.play_move_response) ? view.actions.play_move_response : [view.actions.play_move_response]
				clickable = list2.includes(c.number)
			} else if (view.state === "battle" && view.actions && view.actions.play_battle_card) {
				const list2 = Array.isArray(view.actions.play_battle_card) ? view.actions.play_battle_card : [view.actions.play_battle_card]
				clickable = list2.includes(c.number)
			}
			const cls = clickable ? "card" : "card locked"
			html += `<div class="${cls}${cur}${side}" data-number="${c.number}" data-faction="${faction}"
				${clickable ? `onclick="card_click(event, ${c.number})" oncontextmenu="card_menu(event, ${c.number})"` : ""}
				onmouseenter="card_preview(${c.number})"
				onmouseleave="hide_card_preview()">
				<div class="card-top"><span class="card-ops">${c.ops}</span><span class="card-num">#${c.number}</span></div>
				<div class="card-name">${card_zh[c.name] || c.name}</div>
				<div class="card-flags">${flag_text(c)}</div>
			</div>`
		}
	}
	if (!anyCard) html = '<div class="hand-empty">（无手牌）</div>'
	el.innerHTML = html
}

// 点击卡牌：card_play 状态直接打出；弹出菜单供选择用途
function card_click(evt, number) {
	if (evt) evt.stopPropagation() // 防止全局 click 监听器立即关闭菜单
	if (!view || !view.state) return
	hide_card_preview()
	if (view.state === "card_play") {
		show_card_menu(evt, number)
	} else if (view.state === "event_choice" && view.actions && view.actions.pick_card) {
		send_action("pick_card", number)
	} else if (view.state === "battle_response" && view.actions && view.actions.response_card) {
		// 响应卡：手牌点击打出（cards/dice/rout/end_round 时机）
		const list = Array.isArray(view.actions.response_card) ? view.actions.response_card : [view.actions.response_card]
		if (list.includes(number)) send_action("response_card", number)
	} else if (view.state === "move_response" && view.actions && view.actions.play_move_response) {
		// 移动响应卡（Mud/Stragglers/Column Harassed）
		const list = Array.isArray(view.actions.play_move_response) ? view.actions.play_move_response : [view.actions.play_move_response]
		if (list.includes(number)) send_action("play_move_response", number)
	} else if (view.state === "battle" && view.actions && view.actions.play_battle_card) {
		// 战斗卡阶段
		const list = Array.isArray(view.actions.play_battle_card) ? view.actions.play_battle_card : [view.actions.play_battle_card]
		if (list.includes(number)) send_action("play_battle_card", number)
	} else if (view.state === "cb_discard" && view.actions && view.actions.cb_pick) {
		const list = Array.isArray(view.actions.cb_pick) ? view.actions.cb_pick : [view.actions.cb_pick]
		if (list.includes(number)) send_action("cb_pick", number)
	} else if (view.state === "hg_discard" && view.actions && view.actions.hg_pick) {
		const list = Array.isArray(view.actions.hg_pick) ? view.actions.hg_pick : [view.actions.hg_pick]
		if (list.includes(number)) send_action("hg_pick", number)
	}
}

// 卡牌弹出菜单（PUG 式）
function show_card_menu(evt, number) {
	const menu = document.getElementById("card_popup")
	const card = data.cards[number]
	document.getElementById("card_popup_title").textContent = `${card_zh[card.name] || card.name}（#${card.number}）`
	popup_card = number
	const is_play = view.state === "card_play"
	// card_play：打出 + 弃牌换增援；choose_usage：事件/指挥点
	for (const li of menu.querySelectorAll("li[data-action]")) {
		const act = li.getAttribute("data-action")
		li.hidden = act === "play" || act === "discard_for_reinforce" ? !is_play : is_play
		li.classList.remove("disabled")
	}
	menu.hidden = false
	menu.style.left = evt.clientX + "px"
	menu.style.top = evt.clientY + "px"
	evt.preventDefault()
}

function card_menu(event, number) {
	event.preventDefault()
	show_card_menu(event, number)
}

// 菜单项点击
document.addEventListener("click", (evt) => {
	const menu = document.getElementById("card_popup")
	if (menu.hidden) return
	const li = evt.target.closest("li[data-action]")
	if (li) {
		const act = li.getAttribute("data-action")
		if (li.classList.contains("disabled")) return
		if (act === "play") send_action("play_card", popup_card)
		else if (act === "event") send_action("event")
		else if (act === "cp") send_action("cp")
		else if (act === "discard_for_reinforce") send_action("discard_for_reinforce", popup_card)
		menu.hidden = true
		return
	}
	menu.hidden = true
})

function hide_card_popup() {
	const menu = document.getElementById("card_popup")
	if (menu) menu.hidden = true
}

// 卡牌放大预览
function card_preview(number) {
	const card = data.cards[number]
	if (!card) return
	const el = document.getElementById("card_preview")
	el.innerHTML = `<div class="preview-card">
		<div class="preview-top"><span class="card-ops">${card.ops}</span><span>#${card.number}</span></div>
		<div class="preview-name">${card_zh[card.name] || card.name}</div>
		<div class="preview-en">${card.name}</div>
		<div class="preview-flags">${flag_text(card)}</div>
	</div>`
	el.hidden = false
}

function hide_card_preview() {
	const el = document.getElementById("card_preview")
	if (el) el.hidden = true
}

function flag_text(c) {
	const parts = []
	if (c.flags.j) parts.push("+")
	if (c.flags.f) parts.push("响应")
	if (c.flags.g) parts.push("战斗")
	if (c.flags.l) parts.push("事件")
	if (c.flags.h) parts.push("移除")
	if (c.flags.m) parts.push("洗牌")
	return parts.join(" ")
}

// ---------- 战斗/围城信息面板 ----------
function update_battle_panel() {
	const el = document.getElementById("battle_panel")
	if (!el) return
	if (!view || (view.state !== "battle" && view.state !== "battle_response" && view.state !== "siege_round" && view.state !== "siege_select")) {
		el.hidden = true
		return
	}
	const c = view.combat
	let html = ""
	if (c) {
		const sp = view.pieces.filter((p) => p.space === c.space)
		const att = sp.filter((p) => p.faction === c.att_faction)
		const def = sp.filter((p) => p.faction !== c.att_faction)
		const att_sp = att.reduce((a, p) => a + (p.kind === "unit" ? p.sp : 0), 0)
		const def_sp = def.reduce((a, p) => a + (p.kind === "unit" ? p.sp : 0), 0)
		html += `<b>${space_zh[data.spaces[c.space].name] || data.spaces[c.space].name}</b>`
		if (c.siege) html += `（要塞 ${c.fortress}）`
		html += `<br>${c.siege ? "围攻" : "战斗"} 第 ${c.round} 轮`
		html += `<br>攻方（${FACTION_ZH[c.att_faction]}）：${att_sp} SP${c.cum_def_loss ? " 已歼 " + c.cum_def_loss : ""}`
		if (!c.siege) html += `<br>守方（${FACTION_ZH[c.def_faction]}）：${def_sp} SP${c.cum_att_loss ? " 已歼 " + c.cum_att_loss : ""}`
	}
	el.innerHTML = html
	el.hidden = false
}

// ---------- 图表数据（Wellington 实际规则表） ----------
const CHARTS = {
	battle: {
		title: "战斗骰池表",
		html: `<table class="chart">
			<tr><th>攻方骰面</th><th>守方骰面</th></tr>
			<tr><td>5、6 = 歼灭</td><td>6 = 歼灭，5 = 扰乱</td></tr>
		</table>
		<p><b>骰数修正：</b>每 1 SP = 1 骰；参谋军官 +1；国籍加成 +1；指挥官评级；守方首轮地形（rough+1/pass+2/河+3）；累计损失减骰；战斗卡/事件修正</p>
		<p><b>胜负：</b>总造成伤害大者胜；平局续轮（Massed Grenadiers/High Ground 判给打牌方）</p>
		<p><b>溃败：</b>差值 ≥ 3（Lancers ±1）；溃败时扰乱转损失；胜方持 Lancers 全歼</p>`,
	},
	siege: {
		title: "围攻表",
		html: `<table class="chart">
			<tr><th>要塞等级</th><th>破城条件</th></tr>
			<tr><td>Gibraltar 5 / 其余 3 / Hasty Fort 2</td><td>攻方本轮歼灭+守方累计扰乱 ≥ 要塞等级 且 守方反击 &lt; 攻方强度</td></tr>
		</table>
		<p><b>轮次上限：</b>要塞等级轮（Bombardment/Sappers 可超）</p>
		<p><b>掠夺：</b>1d6 + max(要塞-轮数,0) ≥ 6 → +1 资源</p>
		<p><b>守军全歼</b> → 直接破城</p>`,
	},
	reinforce: {
		title: "增援表",
		html: `<p><b>法国：</b>1d6 + 事件修正 → <table class="chart">
			<tr><th>骰</th><th>1</th><th>2-3</th><th>4-5</th><th>6</th><th>7</th><th>8</th><th>9</th><th>≥10</th></tr>
			<tr><th>CP</th><td>8</td><td>6</td><td>4</td><td>3</td><td>2</td><td>0</td><td>-2</td><td>-4</td></tr>
		</table></p>
		<p><b>英国：</b>4d6（Other Wellesley +1 骰 / Lord Richard -1 骰）；Lisboa 非英控 -4、Porto 非英控 -2</p>
		<p><b>西班牙：</b>2d6 + 西控 KEY/2</p>`,
	},
}

function show_chart(kind) {
	const c = CHARTS[kind]
	if (!c) return
	document.getElementById("charts_title").textContent = c.title
	document.getElementById("charts_body").innerHTML = c.html
	document.getElementById("charts_dialog").hidden = false
}

// 顶栏菜单：外部工具栏按钮已覆盖 战斗表/围攻表/增援表/牌堆/规则，
// ☰ 菜单仅保留框架自带项（笔记/回首页），不再重复添加
function init_toolbar_menu() {
	try {
		// 无模块专属菜单项（避免与外部按钮重复）
	} catch (e) {
		console.log("菜单初始化跳过:", e.message)
	}
}

// ---------- 弹窗 ----------
function show_deck_dialog() {
	const body = document.querySelector("#deck_dialog .dialog_body")
	let html = ""
	if (view) {
		html += `<p>主牌堆：${view.deck_sizes.main} 张 · 弃牌堆：${view.deck_sizes.discard} 张 · 已移除：${view.deck_sizes.removed} 张</p>`
		html += `<p>生效事件：${(view.events || []).map((n) => card_zh[n] || n).join("、") || "无"}</p>`
	}
	body.innerHTML = html
	toggle_dialog("deck_dialog")
}

function show_help_dialog() {
	toggle_dialog("help_dialog")
}

function toggle_dialog(id) {
	const el = document.getElementById(id)
	el.hidden = !el.hidden
}

function hide_dialog(id) {
	document.getElementById(id).hidden = true
}

// ---------- 无对局参数时：自动查找并进入用户的 Wellington 房间 ----------
function auto_enter_game() {
	if (typeof params === "undefined" || params.game_id !== 0) return
	fetch((window.SITE_PREFIX || "") + "/games/active", { credentials: "same-origin" })
		.then((res) => res.text())
		.then((html) => {
			// 提取 Wellington 房间的 /join/{id} 链接（title_name 含 "Wellington"）
			const re = /href="\/join\/(\d+)"[^>]*>#+\d+[^<]*Wellington/i
			const m = html.match(re)
			if (m) {
				location.href = (window.SITE_PREFIX || "") + "/join/" + m[1]
				return
			}
			// 无房间：显示创建引导
			const ti = document.getElementById("turn_info")
			if (ti) ti.innerHTML = "你还没有 Wellington 对局。<br><br>请到 <a href='/games/active'>我的游戏</a> 创建/加入房间"
		})
		.catch(() => {
			const ti = document.getElementById("turn_info")
			if (ti) ti.innerHTML = "未登录或未连接——请先登录后从游戏列表进入"
		})
}

// client.js 约定实现
function on_log(text, i) {
	const el = document.getElementById("log")
	if (!el) return
	if (i === 0) el.innerHTML = ""
	const div = document.createElement("div")
	div.className = /^\s*=/.test(String(text)) ? "logline phase" : "logline"
	// 日志中的卡名「xx」→ 可点击预览
	const html = String(text).replace(/「([^」]+)」/g, (m, name) => {
		const num = zh_to_num[name]
		return num ? `<span class="log-card" onclick="card_preview(${num})" onmouseenter="card_preview(${num})" onmouseleave="hide_card_preview()">「${name}」</span>` : m
	})
	div.innerHTML = html
	el.appendChild(div)
	el.scrollTop = el.scrollHeight
}

function on_prompt(text) {
	return text
}

function on_reply(q, params) {}

function on_init(scenario, options, static_view) {
	init_toolbar_menu()
}

// 暴露给 HTML
Object.assign(window, {
	on_update,
	on_log,
	on_prompt,
	on_reply,
	on_init,
	card_click,
	card_menu,
	card_preview,
	hide_card_preview,
	show_deck_dialog,
	show_chart,
	show_help_dialog,
	toggle_dialog,
	hide_dialog,
})
