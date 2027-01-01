export class EventsOf<E extends object> extends EventTarget {
  on<K extends keyof E & string>(name: K, callback: (e: E[K]) => void) {
    const fn = (event: Event) => callback((event as CustomEvent).detail);
    this.addEventListener(name, fn);
    return () => this.removeEventListener(name, fn);
  }
  emit<K extends keyof E & string>(name: K, detail: E[K]) {
    this.dispatchEvent(new CustomEvent(name, { detail }));
  }
}
