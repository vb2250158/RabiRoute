const labels = {
  account: ["Rabi 账号","Rabi account","Rabi アカウント"],
  login: ["登录","Sign in","ログイン"],
  register: ["注册","Sign up","新規登録"],
  loginTitle: ["登录 Rabi 账号","Sign in to Rabi","Rabi にログイン"],
  registerTitle: ["注册 Rabi 账号","Create a Rabi account","Rabi アカウントを作成"],
  loginIntro: ["在其他电脑登录同一账号，即可连接设备。","Sign in to the same account on another PC to connect your devices.","別の PC で同じアカウントにログインすると、端末を接続できます。"],
  registerIntro: ["注册完成后，这台电脑会自动登录。","This PC signs in automatically after registration.","登録すると、この PC で自動的にログインします。"],
  enableServer: ["启用服务器连接","Enable server connection","サーバー接続を有効にする"],
  username: ["账号","Username","ユーザー名"],
  password: ["密码","Password","パスワード"],
  confirmPassword: ["确认密码","Confirm password","パスワードの確認"],
  registerAndLogin: ["注册并登录","Create account","アカウントを作成"],
  haveAccount: ["已有账号？","Already have an account?","アカウントをお持ちですか？"],
  noAccount: ["还没有账号？","New to Rabi?","初めて利用しますか？"],
  close: ["关闭","Close","閉じる"],
  profile: ["个人资料","Profile","プロフィール"],
  logout: ["登出","Sign out","ログアウト"],
  accountUsername: ["登录账号","Username","ユーザー名"],
  changeAvatar: ["更换头像","Change avatar","画像を変更"],
  change: ["更换","Replace","変更"],
  upload: ["上传","Upload","アップロード"],
  preparingAvatar: ["正在处理头像…","Preparing avatar…","画像を処理中…"],
  uploadingAvatar: ["头像上传中…","Uploading avatar…","プロフィール画像をアップロード中…"],
  avatar: ["头像","Avatar","プロフィール画像"],
  chooseImage: ["选择图片","Choose image","画像を選択"],
  undo: ["撤销更换","Undo change","変更を取り消す"],
  imageHint: ["支持拖放图片，最大 8 MB。","Drag and drop an image up to 8 MB.","8 MB 以下の画像をドラッグ＆ドロップできます。"],
  nickname: ["昵称","Display name","表示名"],
  nicknameHint: ["留空时显示登录账号。","Leave blank to display your username.","空欄の場合はユーザー名を表示します。"],
  cancel: ["取消","Cancel","キャンセル"],
  save: ["保存","Save","保存"],
  passwordMismatch: ["两次输入的密码不一致。","Passwords do not match.","パスワードが一致しません。"],
  invalidProfile: ["请检查资料后重试。","Check the profile details and try again.","プロフィールの内容を確認して、もう一度お試しください。"],
  failure: ["操作失败，请重试。","Something went wrong. Try again.","操作に失敗しました。もう一度お試しください。"],
  timeout: ["连接超时，请核对当前登录状态。","The request timed out. Check whether you’re signed in.","接続がタイムアウトしました。ログイン状態を確認してください。"],
  readProfileError: ["暂时无法读取资料，请重新打开。","Could not load your profile. Reopen this dialog to retry.","プロフィールを読み込めませんでした。画面を開き直してください。"],
  imageInvalid: ["请选择不超过 8 MB 的 PNG、JPEG、WebP 或 GIF 图片。","Choose a valid PNG, JPEG, WebP, or GIF up to 8 MB.","8 MB 以下の PNG、JPEG、WebP、GIF 画像を選択してください。"],
};

type AccountCopy = { [Key in keyof typeof labels]: string };

export function accountCopy(language: string): AccountCopy {
  const index = language === "ja" ? 2 : language === "en" ? 1 : 0;
  return Object.fromEntries(Object.entries(labels).map(([key, values]) => [key, values[index]])) as AccountCopy;
}
