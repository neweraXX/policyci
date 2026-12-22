// Replays the two outcomes. Without JavaScript or with reduced motion the still picture stays.
const scenes = document.querySelector('.scenes');
const replay = document.querySelector('.call button');
if (scenes && replay && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
  const play = () => {
    scenes.classList.remove('playing');
    void scenes.offsetWidth; // restart the CSS animations
    scenes.classList.add('playing');
  };
  replay.hidden = false;
  replay.addEventListener('click', play);
  play();
}
