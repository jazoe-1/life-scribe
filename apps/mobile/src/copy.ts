/**
 * Product-facing shell copy. Domain and protocol identifiers stay outside this
 * module so they cannot accidentally appear in ordinary navigation or empty
 * states.
 */
export const copy = {
  brand: '生平',
  nav: {
    echo: '回响',
    book: '书',
    community: '社区',
    me: '我的',
    assistant: '助手',
    mail: '邮册',
    basket: '素材篓',
    settings: '偏好设置',
  },
  actions: {
    record: '记下一刻',
    capture: '记一句',
    openPage: '翻开这一页',
    nextPage: '换一页',
    more: '更多',
  },
  empty: {
    page: '还没有页',
    content: '还没有内容',
  },
} as const;
