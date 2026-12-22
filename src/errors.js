// 利用者に表示してよいエラー（入力ミスや予約の重なりなど）
export class UserError extends Error {
  constructor(message, extra = {}) {
    super(message);
    this.extra = extra;
  }
}
