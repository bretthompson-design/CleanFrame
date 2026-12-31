/* HDMI ports to offer even when the TV does not report them. On the 2025 Frame Pro the TV's own
   Micro HDMI port is HDMI 5, apart from the four on the Wireless One Connect box. */
window.CleanFrameExtraInputs = window.__tv ? [] : [5]; /* the browser checks model a TV without extras */
