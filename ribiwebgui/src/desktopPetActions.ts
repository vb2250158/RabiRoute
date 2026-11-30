import type { DesktopPetPackSummary } from "./desktopPetClient";

const actionLabels: Record<string, string> = {
  idle: "待机",
  sleep: "睡觉",
  "fall-asleep": "入睡",
  "wake-up": "醒来",
  attention: "回应",
  drag: "拖动",
  move: "走路",
  run: "奔跑",
  "teleport-out": "传送离开",
  "teleport-in": "传送抵达",
  thinking: "思考",
  talking: "说话",
  working: "工作中",
  success: "完成",
  error: "任务出错",
  concerned: "担心",

  "idle-reading": "读书",
  "idle-wave": "挥手",
  "idle-pout": "噘嘴",
  "idle-cover-mouth": "捂嘴",
  "idle-look-around": "环顾四周",
  "idle-stretch": "伸懒腰",

  "work-idle": "工作 · 待机",
  "work-type": "工作 · 打字",
  "work-read": "工作 · 阅读",
  "work-stretch": "工作 · 伸懒腰",
  "work-nod": "工作 · 点头",
  "watch-idle": "观看 · 待机",
  "watch-look-around": "观看 · 环顾四周",
  "watch-attention": "观看 · 回应",
  "play-idle": "游戏 · 待机",
  "play-wave": "游戏 · 挥手",
  "play-success": "游戏 · 庆祝",
  "quiet-idle": "安静 · 待机",
  "quiet-stretch": "安静 · 伸懒腰",
  "quiet-attention": "安静 · 回应",
  "other-idle": "其他模式 · 待机",
  "other-look-around": "其他模式 · 环顾四周",
  "other-wave": "其他模式 · 挥手",
  "uncertain-idle": "模式待定 · 待机",
  "uncertain-look-around": "模式待定 · 环顾四周",
  "uncertain-attention": "模式待定 · 回应"
};

export function desktopPetActions(pack: DesktopPetPackSummary) {
  return Object.entries(pack.states).map(([id, animation]) => {
    const uses: string[] = [];
    if (id === "idle") uses.push("默认待机");
    if (id === pack.idleBehavior?.sleepState) uses.push("空闲后休眠");
    if (pack.idleBehavior?.randomStates.includes(id)) uses.push("空闲时随机播放");
    if (id === "attention") uses.push("点击桌宠");
    if (id === "drag") uses.push("拖动桌宠");
    if (id === "move") uses.push("闲逛时走路");
    if (id === "run") uses.push("较远距离移动时奔跑");
    if (id === "teleport-out" || id === "teleport-in") uses.push("跨屏传送");
    if (id === "success") uses.push("任务完成");
    if (id === "concerned") uses.push("任务未完成或连接中断");
    const modeUses = Object.entries(pack.modeAnimationSets || {}).flatMap(([mode, group]) => [
      ...(group.idleState === id ? [`${mode}：模式待机`] : []),
      ...(group.randomStates.includes(id) ? [`${mode}：随机动作`] : []),
      ...(group.clickStates.includes(id) ? [`${mode}：点击动作`] : [])
    ]);
    uses.push(...modeUses);
    return {
      id, animation, name: Object.hasOwn(actionLabels, id) ? actionLabels[id] : id,
      group: id === "idle" || id === pack.idleBehavior?.sleepState ? "待机与休眠"
        : ["success", "concerned"].includes(id) ? "任务与连接反馈"
        : ["attention", "drag"].includes(id) ? "鼠标交互"
        : ["move", "run", "teleport-out", "teleport-in"].includes(id) ? "移动与传送"
        : modeUses.length ? "陪伴模式动作"
        : pack.idleBehavior?.randomStates.includes(id) ? "空闲随机动作" : "其他动作",
      uses: uses.length ? uses : ["手动播放"],
      staticImage: animation.type === "png-sequence" && animation.assets.length === 1
    };
  });
}
