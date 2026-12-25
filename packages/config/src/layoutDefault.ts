/**
 * 出厂默认布局（D158）：随包「演示仓库」首次播种用的布局形状。
 *
 * 与 `blueprintDefault.ts` 的 `DEFAULT_BLUEPRINT` **逐层配对**——`l_main`（主界面）挂 21 个面板
 * （含中栏「媒体 / 漫画 / 图书 / 档案」四个标签组），`l_2`（界面 2）只挂 `sources`。
 * 两者必须一起改：只改一侧，全新安装就会出现「界面有面板、画布无节点」（或反之）。
 *
 * `""` 是层无关快照，语义上等同 `l_main`：解析时先取当前层、再取 `""`（RFC 0011 决策 1）。
 * 面板标题**不写在这里**——文案随语言变化，播种时由 `panelTitle(id, t)` 现填。
 *
 * 改这个常量后必须跑 `pnpm check:blueprint-pair`（CI 也跑）：它会逐层比对面板集合。
 */

/** 单层布局状态（dockview `toJSON` 的形状，只声明本文件用到的字段）。 */
export interface LayoutLayerState {
  grid?: { root?: unknown; width?: number; height?: number; orientation?: string };
  panels?: Record<
    string,
    {
      id?: string;
      contentComponent?: string;
      tabComponent?: string;
      renderer?: string;
      title?: string;
      minimumWidth?: number;
      minimumHeight?: number;
    }
  >;
  activeGroup?: string;
}

/** 按蓝图层 key 存放的出厂布局。`""` = 层无关快照。 */
export const DEFAULT_LAYOUT_LAYERS: Readonly<Record<string, LayoutLayerState>> = {
  l_main: {
    "activeGroup": "4",
    "grid": {
      "height": 744,
      "orientation": "HORIZONTAL",
      "root": {
        "data": [
          {
            "data": [
              {
                "data": {
                  "activeView": "repo",
                  "id": "1",
                  "views": [
                    "repo",
                    "tasks"
                  ]
                },
                "size": 133,
                "type": "leaf"
              },
              {
                "data": {
                  "activeView": "sources",
                  "id": "2",
                  "views": [
                    "sources",
                    "albums"
                  ]
                },
                "size": 611,
                "type": "leaf"
              }
            ],
            "size": 213,
            "type": "branch"
          },
          {
            "data": {
              "activeView": "media",
              "id": "4",
              "tabGroups": [
                {
                  "collapsed": true,
                  "color": "blue",
                  "id": "tg_media",
                  "label": "媒体",
                  "panelIds": [
                    "media",
                    "imageviewer",
                    "player",
                    "musicpreview",
                    "music"
                  ]
                },
                {
                  "collapsed": true,
                  "color": "rose",
                  "id": "tg_manga",
                  "label": "漫画",
                  "panelIds": [
                    "mangapreview",
                    "mangareader"
                  ]
                },
                {
                  "collapsed": true,
                  "color": "emerald",
                  "id": "tg_book",
                  "label": "图书",
                  "panelIds": [
                    "bookpreview",
                    "bookreader"
                  ]
                },
                {
                  "collapsed": true,
                  "color": "violet",
                  "id": "tg-4-0",
                  "label": "档案",
                  "panelIds": [
                    "programprofile",
                    "mangaprofile",
                    "bookprofile"
                  ]
                }
              ],
              "views": [
                "media",
                "imageviewer",
                "player",
                "musicpreview",
                "music",
                "mangapreview",
                "mangareader",
                "programprofile",
                "mangaprofile",
                "bookprofile",
                "bookpreview",
                "bookreader",
                "programpreview"
              ]
            },
            "size": 825,
            "type": "leaf"
          },
          {
            "data": [
              {
                "data": {
                  "activeView": "color",
                  "id": "6",
                  "views": [
                    "color"
                  ]
                },
                "size": 93,
                "type": "leaf"
              },
              {
                "data": {
                  "activeView": "viewer",
                  "id": "7",
                  "views": [
                    "viewer",
                    "tags"
                  ]
                },
                "size": 361,
                "type": "leaf"
              },
              {
                "data": {
                  "activeView": "metadata",
                  "id": "10",
                  "views": [
                    "metadata"
                  ]
                },
                "size": 290,
                "type": "leaf"
              }
            ],
            "size": 230,
            "type": "branch"
          }
        ],
        "size": 744,
        "type": "branch"
      },
      "width": 1268
    },
    "panels": {
      "albums": {
        "contentComponent": "albums",
        "id": "albums",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "bookpreview": {
        "contentComponent": "bookpreview",
        "id": "bookpreview",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "bookprofile": {
        "contentComponent": "bookprofile",
        "id": "bookprofile",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "bookreader": {
        "contentComponent": "bookreader",
        "id": "bookreader",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "color": {
        "contentComponent": "color",
        "id": "color",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "imageviewer": {
        "contentComponent": "imageviewer",
        "id": "imageviewer",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "mangapreview": {
        "contentComponent": "mangapreview",
        "id": "mangapreview",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "mangaprofile": {
        "contentComponent": "mangaprofile",
        "id": "mangaprofile",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "mangareader": {
        "contentComponent": "mangareader",
        "id": "mangareader",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "media": {
        "contentComponent": "media",
        "id": "media",
        "minimumHeight": 22,
        "minimumWidth": 6,
        "renderer": "always",
        "tabComponent": "props.defaultTabComponent"
      },
      "metadata": {
        "contentComponent": "metadata",
        "id": "metadata",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "music": {
        "contentComponent": "music",
        "id": "music",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "musicpreview": {
        "contentComponent": "musicpreview",
        "id": "musicpreview",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "player": {
        "contentComponent": "player",
        "id": "player",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "programpreview": {
        "contentComponent": "programpreview",
        "id": "programpreview",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "programprofile": {
        "contentComponent": "programprofile",
        "id": "programprofile",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "repo": {
        "contentComponent": "repo",
        "id": "repo",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "sources": {
        "contentComponent": "sources",
        "id": "sources",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "tags": {
        "contentComponent": "tags",
        "id": "tags",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "tasks": {
        "contentComponent": "tasks",
        "id": "tasks",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "viewer": {
        "contentComponent": "viewer",
        "id": "viewer",
        "minimumHeight": 22,
        "minimumWidth": 6
      }
    }
  },
  l_2: {
    "activeGroup": "1",
    "grid": {
      "height": 744,
      "orientation": "HORIZONTAL",
      "root": {
        "data": [
          {
            "data": {
              "activeView": "sources",
              "id": "1",
              "views": [
                "sources"
              ]
            },
            "size": 1280,
            "type": "leaf"
          }
        ],
        "size": 1280,
        "type": "branch"
      },
      "width": 1280
    },
    "panels": {
      "sources": {
        "contentComponent": "sources",
        "id": "sources"
      }
    }
  },
  "": {
    "activeGroup": "4",
    "grid": {
      "height": 744,
      "orientation": "HORIZONTAL",
      "root": {
        "data": [
          {
            "data": [
              {
                "data": {
                  "activeView": "repo",
                  "id": "1",
                  "views": [
                    "repo",
                    "tasks"
                  ]
                },
                "size": 133,
                "type": "leaf"
              },
              {
                "data": {
                  "activeView": "sources",
                  "id": "2",
                  "views": [
                    "sources",
                    "albums"
                  ]
                },
                "size": 611,
                "type": "leaf"
              }
            ],
            "size": 213,
            "type": "branch"
          },
          {
            "data": {
              "activeView": "media",
              "id": "4",
              "tabGroups": [
                {
                  "collapsed": true,
                  "color": "blue",
                  "id": "tg_media",
                  "label": "媒体",
                  "panelIds": [
                    "media",
                    "imageviewer",
                    "player",
                    "musicpreview",
                    "music"
                  ]
                },
                {
                  "collapsed": true,
                  "color": "rose",
                  "id": "tg_manga",
                  "label": "漫画",
                  "panelIds": [
                    "mangapreview",
                    "mangareader"
                  ]
                },
                {
                  "collapsed": true,
                  "color": "emerald",
                  "id": "tg_book",
                  "label": "图书",
                  "panelIds": [
                    "bookpreview",
                    "bookreader"
                  ]
                },
                {
                  "collapsed": true,
                  "color": "violet",
                  "id": "tg-4-0",
                  "label": "档案",
                  "panelIds": [
                    "programprofile",
                    "mangaprofile",
                    "bookprofile"
                  ]
                }
              ],
              "views": [
                "media",
                "imageviewer",
                "player",
                "musicpreview",
                "music",
                "mangapreview",
                "mangareader",
                "programprofile",
                "mangaprofile",
                "bookprofile",
                "bookpreview",
                "bookreader",
                "programpreview"
              ]
            },
            "size": 825,
            "type": "leaf"
          },
          {
            "data": [
              {
                "data": {
                  "activeView": "color",
                  "id": "6",
                  "views": [
                    "color"
                  ]
                },
                "size": 93,
                "type": "leaf"
              },
              {
                "data": {
                  "activeView": "viewer",
                  "id": "7",
                  "views": [
                    "viewer",
                    "tags"
                  ]
                },
                "size": 361,
                "type": "leaf"
              },
              {
                "data": {
                  "activeView": "metadata",
                  "id": "10",
                  "views": [
                    "metadata"
                  ]
                },
                "size": 290,
                "type": "leaf"
              }
            ],
            "size": 230,
            "type": "branch"
          }
        ],
        "size": 744,
        "type": "branch"
      },
      "width": 1268
    },
    "panels": {
      "albums": {
        "contentComponent": "albums",
        "id": "albums",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "bookpreview": {
        "contentComponent": "bookpreview",
        "id": "bookpreview",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "bookprofile": {
        "contentComponent": "bookprofile",
        "id": "bookprofile",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "bookreader": {
        "contentComponent": "bookreader",
        "id": "bookreader",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "color": {
        "contentComponent": "color",
        "id": "color",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "imageviewer": {
        "contentComponent": "imageviewer",
        "id": "imageviewer",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "mangapreview": {
        "contentComponent": "mangapreview",
        "id": "mangapreview",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "mangaprofile": {
        "contentComponent": "mangaprofile",
        "id": "mangaprofile",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "mangareader": {
        "contentComponent": "mangareader",
        "id": "mangareader",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "media": {
        "contentComponent": "media",
        "id": "media",
        "minimumHeight": 22,
        "minimumWidth": 6,
        "renderer": "always",
        "tabComponent": "props.defaultTabComponent"
      },
      "metadata": {
        "contentComponent": "metadata",
        "id": "metadata",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "music": {
        "contentComponent": "music",
        "id": "music",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "musicpreview": {
        "contentComponent": "musicpreview",
        "id": "musicpreview",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "player": {
        "contentComponent": "player",
        "id": "player",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "programpreview": {
        "contentComponent": "programpreview",
        "id": "programpreview",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "programprofile": {
        "contentComponent": "programprofile",
        "id": "programprofile",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "repo": {
        "contentComponent": "repo",
        "id": "repo",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "sources": {
        "contentComponent": "sources",
        "id": "sources",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "tags": {
        "contentComponent": "tags",
        "id": "tags",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "tasks": {
        "contentComponent": "tasks",
        "id": "tasks",
        "minimumHeight": 22,
        "minimumWidth": 6
      },
      "viewer": {
        "contentComponent": "viewer",
        "id": "viewer",
        "minimumHeight": 22,
        "minimumWidth": 6
      }
    }
  },
};
