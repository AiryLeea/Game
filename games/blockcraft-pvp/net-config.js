window.BC_NET_CONFIG = {
  signalUrl: 'auto', // Same-origin /sig, an explicit WebSocket URL, or 'off'
  stun: [ // [] disables STUN
    'stun:stun.miwifi.com:3478',
    'stun:stun.chat.bilibili.com:3478',
    'stun:stun.hitv.com:3478',
    'stun:stun.douyucdn.cn:18000',

    // Additional endpoints from https://ip.skk.moe/stun
    'stun:39.107.142.158:3478',
    'stun:stun.cloudflare.com:3478',
    'stun:stun.qq.com:3478',
    'stun:jp1.stun.twilio.com:3478',

    'stun:stun.cdnbye.com:3478',
    'stun:stun.l.google.com:19302',
    'stun:stun.douyucdn.cn:3478',
    'stun:sg1.stun.twilio.com:3478',

    'stun:stun.nextcloud.com:443',
    'stun:stun1.l.google.com:19302',
    'stun:ipv4.am.i.mullvad.net:3478',
    'stun:stun1.douyucdn.cn:3478',

    'stun:global.stun.twilio.com:3478',
    'stun:stun.nextcloud.com:3478',
    'stun:stun2.l.google.com:19302',
    'stun:ipv6.am.i.mullvad.net:3478',

    'stun:us1.stun.twilio.com:3478',
    'stun:stun3.l.google.com:19302',
    'stun:stunserver.stunprotocol.org:3478',
    'stun:us2.stun.twilio.com:3478',
    'stun:stun4.l.google.com:19302'
  ],
  brokers: ['wss://broker-cn.emqx.io:8084/mqtt'], // [] disables public MQTT discovery
  coordination: true,
  adaptive: true,
  playerRelay: true,
  dualPath: true,
  checkpoint: true,
  worker: true
};
