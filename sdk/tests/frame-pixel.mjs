// Pass to page.addInitScript. Raster frames live only on the GPU.
export function installFramePixel() {
  window.framePixel = (renderer, texture, x, y) => {
    const gl = renderer.getContext();
    const previous = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const target = gl.createFramebuffer();
    const pixel = new Uint8Array(4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target);
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      renderer.properties.get(texture).__webglTexture,
      0,
    );
    gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    gl.bindFramebuffer(gl.FRAMEBUFFER, previous);
    gl.deleteFramebuffer(target);
    return [...pixel];
  };
}
