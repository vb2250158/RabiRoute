import type { Instruction, InstructionShape } from './deviceInstructionCatalog';

export const instructionPurpose: Record<string, string> = {
  'screen.wait': '使用上一次截图的来源等待同一区域变化，也可以确认当前画面是否与参考截图一致。',
  'screen.capture': '只查看画面，不接管键鼠。可指定窗口、显示器或区域。',
  'screen.capture.background': '直接截取指定 Windows 窗口的内容，可用于后台观察。',
  'screen.ocr': '从指定画面识别文字。填写查找文字后，可返回匹配的位置。',
  'screen.match-template': '在指定画面中查找 PNG 模板，返回匹配状态、分数和位置。',
  'windows.inspect': '按名称和角色读取 Windows 窗口控件的值、选中项和状态。',
  'windows.list': '查找当前窗口及其句柄和进程 ID，供窗口截图、前台切换或后台输入使用。',
  'windows.activate': '把指定的 Windows 窗口切到前台。',
  'displays.list': '列出显示器和坐标布局，供后续截图和定位使用。',
  'input.background': '向指定的 Windows 窗口投递输入，坐标以接收窗口的客户区为准。',
  'input.perform': '按数组顺序执行一批键鼠或触屏动作，可在动作完成后回拍。',
  'input.execute': '在已建立的控制会话中按顺序执行一批输入。',
  'input.status': '用原请求 ID 查询那次输入的执行状态。',
  'input.cancel': '用原请求 ID 取消尚在执行的输入。',
  'input.gamepad': '按顺序发送手柄状态和各帧的保持时间。',
  'control.begin': '明确需要控制时进入会话并取得控制编号。只看屏幕请用 screen.capture。',
  'control.status': '查询指定会话的控制状态。',
  'control.end': '结束指定会话并释放输入控制。',
  'annotation.show': '在选定画面位置显示标注。',
  'annotation.update': '更新已显示标注的内容或位置。',
  'annotation.status': '查询当前画面上已有的标注。',
  'annotation.clear': '移除指定标注。',
  'annotation.track.start': '从提供的参考画面开始跟踪标注目标。',
  'annotation.track.status': '查看某次跟踪的当前状态。',
  'annotation.track.stop': '结束指定的跟踪任务。',
  'recording.start': '在选定设备上开始录屏。',
  'recording.export': '选取已完成的录像片段，按时间轴添加字幕、局部放大、高亮和鼠标点击提示，导出 MP4、WebP 或 GIF。用新录像 ID 查询进度。',
  'recording.pause': '暂时停止当前录像采集。',
  'recording.resume': '继续采集已经暂停的录像。',
  'recording.stop': '结束录像采集并取得最终状态。',
  'recording.save': '保存选定的录像内容。',
  'recording.clip': '从已有录像截取指定时段。',
  'recording.cache.status': '查看当前设备的录像缓存情况。',
  'file.list': '列出指定目录中的文件和子目录。',
  'file.stat': '查询文件的大小和版本，以便读取或校验文件。',
  'file.read': '按位置分段读取文件内容。',
  'file.mkdir': '在目标设备创建目录。',
  'file.rename': '更改目标文件或目录的名称。',
  'file.delete': '删除指定的文件或目录。',
  'upload.begin': '建立上传任务，取得后续写入使用的编号。',
  'upload.write': '将一块数据写入现有上传任务。',
  'upload.status': '查询上传进度，核对已接收位置。',
  'upload.commit': '完成上传并确认结果。',
  'upload.abort': '取消指定的上传任务。',
  'apps.list': '查询目标可打开的应用及其标识。',
  'apps.open': '在目标设备上打开指定应用。',
  'recording.status': '查看录屏状态和已有录像信息。',
  'display.open': '打开 Android 独立屏，并取得用于后续操控的目标。',
  'display.close': '关闭指定的 Android 独立屏。',
  list: '查看设备可用的终端类型和现有会话。',
  open: '打开交互终端，或提供 command 运行命令。background 随命令结束，resident 保持受管进程，detached 仅确认启动 PID。',
  get: '按原会话编号查询状态和下一输入序号。结果未知时先查询，不重复发送。',
  input: '向已有终端会话发送输入。',
  resize: '调整终端的行数和列数。',
  close: '关闭指定受管终端及其子进程。已脱离的进程独立运行。',
};

const commonParameters: Record<string, string> = {
  sourceRecordingId: '已完成的原录像 ID。可以用 recording.status 查询文件列表。',
  fileIndex: '原录像 files 数组中的序号，从 0 开始。每次导出一段画面。',
  fromMs: '从所选片段开头算起的毫秒数。',
  timeline: '按成片时间填写字幕、聚焦、高亮和鼠标提示。时间用毫秒，位置和尺寸用原画面的比例（0 到 1）。',
  source: '沿用上一次截图返回的完整来源。窗口、区域和布局标识需与原图一致。',
  waitMs: '最长等待时间，单位为毫秒。',
  condition: 'changed 等待画面变化。matches-reference 等待画面和参考图一致。',
  windowId: '窗口句柄，由 windows.list 返回。',
  pid: '窗口所属进程的 ID，由 windows.list 返回。',
  receiverWindowId: '实际接收输入的子窗口句柄。',
  actions: '按数组顺序执行。展开查看每种动作的字段。',
  frames: '按顺序发送的手柄状态列表。',
  intent: '用一句话说明本次操作的目的。',
  captureAfter: '操作完成后截图，或等待指定的画面结果。',
  capture: '截图选项，可以指定区域或窗口。',
  maxWidth: '输出图像的最大宽度，单位为像素。',
  displayId: '目标显示器的 ID。',
  layoutRevision: '截图所用的显示布局版本。',
  region: '要观察的矩形区域。',
  query: '用于查找的关键词。',
  limit: '最多返回的条数。',
  path: '目标设备上的文件或目录路径。',
  offset: '读取或写入的起点，以字节计。',
  text: '要查找的文字。留空时识别画面中的全部文字。',
  languages: 'OCR 使用的语言，eng 为英语，chi_sim 为简体中文。',
  template: '要查找的 PNG 图片，使用 Base64 编码。',
  threshold: '判断匹配的最低分数，默认 0.98。',
  requestId: '操作的唯一编号，后续可用它查询原请求。',
};

export function instructionParameterDescription(item: Instruction, name: string) {
  if (item.action === 'recording.export') {
    const descriptions: Record<string, string> = {
      recordingId: '新成片的唯一编号。修改导出设置后，请换一个新编号。',
      durationMs: '截取原片的时长，单位为毫秒。留空则截取到片段结束。',
      speed: '播放倍速。调整倍速后，请按成片时长设置时间轴。',
      fps: '每秒帧数。动图最多 900 帧，视频最多 18000 帧。',
      permanent: '开启后永久保存成片，关闭时按设备的缓存设置清理。',
    };
    if (descriptions[name]) return descriptions[name];
  }
  if (name === 'text' && item.action !== 'screen.ocr') return undefined;
  return commonParameters[name];
}

type ReturnField = readonly [name: string, type: string, description: string];
const screenshot: ReturnField[] = [
  ['data', 'string', '图像的 Base64 数据。'],
  ['mimeType', 'string', '图像的媒体类型。'],
  ['width / height', 'number', '返回图像的像素宽度和高度。'],
  ['source', 'object', '截图来源，可用于后续定位、输入或等待画面。'],
];
const position: ReturnField[] = [
  ['x / y', 'number', '唯一匹配时返回中心坐标。'],
  ['bounds', 'object', '唯一匹配时返回命中的矩形范围。'],
  ['source', 'object', '识别结果对应的截图来源。'],
];

export const instructionReturns: Record<string, ReturnField[]> = {
  'recording.export': [
    ['recordingId', 'string', '成片的录像 ID。用 recording.status 查进度，recording.stop 取消。'],
    ['state', 'string', 'clipping 表示正在导出，completed 表示成片可读。'],
    ['files', 'array', '导出成功后返回文件路径、格式和大小。'],
  ],
  'screen.capture': screenshot,
  'screen.capture.background': screenshot.filter(([name]) => name !== 'source'),
  'screen.wait': [
    ['state', 'string', 'changed 表示已变化，matched 表示命中参考画面，unchanged 或 not-matched 表示等到超时。目标变化、取消或已有等待任务时，也会返回对应状态。'],
    ['capture', 'object', '符合条件时返回新的截图和截图来源。'],
  ],
  'screen.ocr': [
    ['state', 'string', '识别状态。recognized 表示已读取文字，matched、not-matched 和 ambiguous 分别表示唯一命中、未命中和有多处命中。'],
    ['text', 'string', '识别到的文字。'],
    ['hits', 'array', '命中的各处位置和置信度。'],
    ...position,
  ],
  'screen.match-template': [
    ['state', 'string', '模板匹配状态，包括唯一命中、未命中和有多处命中。'],
    ['score', 'number', '模板相似度分数。'],
    ...position,
  ],
  'windows.inspect': [['controls', 'array', '符合条件的控件及其可用状态。'], ['truncated', 'boolean', '结果是否不完整。'], ['visited', 'integer', '已检查的控件数量。']],
  'windows.list': [['windows', 'array', '符合条件的窗口，包含标题、句柄和进程 ID。'], ['truncated', 'boolean', '窗口列表是否已截断。']],
  'displays.list': [['displays', 'array', '显示器和各自的坐标范围。'], ['layoutRevision', 'string', '当前显示布局版本。'], ['foregroundDisplayId', 'string', '前台窗口所在的显示器。']],
  'input.background': [['state', 'string', '输入投递状态。posted 表示窗口消息已投递，可用截图确认实际效果。']],
  'input.perform': [['state', 'string', '本批输入的执行状态。'], ['requestId', 'string', '有回执时可凭原请求编号继续查询。'], ['capture', 'object', '要求回拍时返回的画面结果。']],
  'input.status': [['state', 'string', '原请求的执行状态。']],
  'file.stat': [['path', 'string', '文件路径。'], ['size', 'number', '文件字节数。'], ['version', 'string', '文件版本，用于后续分段读取。'], ['chunkBytes', 'number', '建议的分块字节数。']],
  'file.read': [['data', 'string', '本段文件内容的 Base64 数据。'], ['offset / nextOffset', 'number', '当前分段和下一段的起点。'], ['eof', 'boolean', '是否已读到文件尾。'], ['size', 'number', '文件大小。'], ['version', 'string', '文件版本。'], ['sha256', 'string', '数据校验值。']],
  'upload.begin': [['uploadId', 'string', '本次上传任务的编号。'], ['state', 'string', '上传状态。'], ['offset', 'number', '下一块数据的写入位置。']],
  list: [['shells', 'array', '这台设备可用的终端类型。'], ['sessions', 'array', '这台设备的终端会话。']],
  open: [['terminalId', 'string', '新终端的会话编号。'], ['shell / cwd', 'string', '终端类型与当前目录。'], ['state', 'string', '会话状态。'], ['nextInputSequence', 'number', '下一条输入的序号。']],
};

export function instructionType(shape: InstructionShape): string {
  const alternatives = shape.anyOf ?? shape.oneOf;
  if (alternatives) return [...new Set(alternatives.map(instructionType))].join(' / ');
  if (shape.items) return `array<${instructionType(shape.items)}>`;
  if (shape.const !== undefined) return typeof shape.const;
  return (Array.isArray(shape.type) ? shape.type.join(' / ') : shape.type) ?? (shape.properties ? 'object' : '—');
}

export function instructionConstraints(shape: InstructionShape) {
  const values = shape.enum ?? (shape.const !== undefined ? [shape.const] : []);
  const maximum = shape.maximum === Number.MAX_SAFE_INTEGER ? undefined : shape.maximum;
  return { values, defaultValue: shape.default, min: shape.minimum ?? shape.minItems, max: maximum ?? shape.maxItems ?? shape.maxLength };
}
