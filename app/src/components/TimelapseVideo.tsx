import { useEffect, useRef, useState } from "react";
import { api, inHub } from "../api";

/**
 * Plays a timelapse's video. A phone streams it from the Hub; when its player
 * can't open the Hub's address by itself (some refuse the Hub's own
 * certificate), the page fetches the whole file instead. `onFail` gets the
 * reason when neither works, so the pictures can take over.
 */
export default function TimelapseVideo(props: { path: string; stamp: string; poster?: string | null; label: string; onFail: (why: string) => void }) {
  const { path, stamp } = props;
  const [src, setSrc] = useState<string | null>(null);
  const [whole, setWhole] = useState(!inHub);
  const [poster, setPoster] = useState<string>();
  const fail = useRef(props.onFail);
  fail.current = props.onFail;

  useEffect(() => {
    setWhole(!inHub);
  }, [path, stamp]);

  useEffect(() => {
    if (!whole) {
      setSrc(api.mediaVideoStream(path, stamp));
      return;
    }
    let dead = false;
    let url: string | null = null;
    setSrc(null);
    api
      .mediaVideoBlob(path, stamp)
      .then((blob) => {
        if (dead) return;
        url = URL.createObjectURL(blob);
        setSrc(url);
      })
      .catch((e) => {
        if (!dead) fail.current(String(e).replace(/^\w*Error:\s*/, ""));
      });
    return () => {
      dead = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [path, stamp, whole]);

  useEffect(() => {
    if (!props.poster) return;
    let dead = false;
    api.mediaPicture(props.poster).then((u) => { if (!dead) setPoster(u); }).catch(() => {});
    return () => {
      dead = true;
    };
  }, [props.poster]);

  if (!src) return poster ? <img src={poster} alt="Loading the video" /> : <div className="muted small">Loading the video…</div>;
  return (
    <video
      key={src}
      className="tl-video"
      src={src}
      poster={poster}
      aria-label={props.label}
      controls
      autoPlay
      muted
      loop
      playsInline
      onError={() => (whole ? props.onFail("This device can't play the video.") : setWhole(true))}
    />
  );
}
