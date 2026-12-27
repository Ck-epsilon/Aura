// DeepSeek whale tail used as the end of the rectangular speech bubble.
// Source: Simple Icons "DeepSeek" path (https://cdn.simpleicons.org/deepseek).
// The outer contour is cropped to its tail region and joined to a rounded
// rectangular body; the body is deliberately a rectangle, not an oval.
const WHALE_SILHOUETTE = "M23.748 4.651c-.254-.124-.364.113-.512.233-.051.04-.094.09-.137.137-.372.397-.806.657-1.373.626-.829-.046-1.537.214-2.163.848-.133-.782-.575-1.248-1.247-1.548-.352-.155-.708-.311-.955-.65-.172-.24-.219-.509-.305-.774-.055-.16-.11-.323-.293-.35-.2-.031-.278.136-.356.276-.313.572-.434 1.202-.422 1.84.027 1.436.633 2.58 1.838 3.393.137.094.172.187.129.323-.082.28-.18.553-.266.833-.055.179-.137.218-.328.14a5.5 5.5 0 0 1-1.737-1.179c-.857-.828-1.631-1.743-2.597-2.46a12 12 0 0 0-.689-.47c-.985-.957.13-1.743.387-1.836.27-.098.094-.433-.778-.428-.872.003-1.67.295-2.687.685a3 3 0 0 1-.465.136 9.6 9.6 0 0 0-2.883-.101c-1.885.21-3.39 1.1-4.497 2.622C.082 8.776-.231 10.854.152 13.02c.403 2.284 1.568 4.175 3.36 5.653 1.857 1.533 3.997 2.284 6.438 2.14 1.482-.085 3.132-.284 4.994-1.86.47.234.962.328 1.78.398.629.058 1.235-.031 1.705-.129.735-.155.684-.836.418-.961-2.155-1.004-1.682-.595-2.112-.926 1.095-1.295 2.768-3.598 3.284-6.733.05-.346.115-.834.108-1.114-.004-.171.035-.238.23-.257a4.2 4.2 0 0 0 1.545-.475c1.397-.763 1.96-2.016 2.093-3.517.02-.23-.004-.467-.247-.588";

export function WhaleSpeechBubble({
  kind = 'reply',
  role,
  ariaLabel,
  children,
}) {
  return (
    <div
      className={`pet-speech pet-whale-bubble is-${kind}`}
      data-hit-region
      role={role}
      aria-label={ariaLabel}
    >
      <svg
        className="pet-whale-tail"
        viewBox="15.8 4.65 8.2 7.6"
        aria-hidden="true"
        focusable="false"
      >
        <path d={WHALE_SILHOUETTE} vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="pet-whale-body">
        <span className="pet-whale-eye" aria-hidden="true" />
        <div className="pet-whale-copy">
          <div className="pet-whale-text">{children}</div>
        </div>
      </div>
    </div>
  );
}
