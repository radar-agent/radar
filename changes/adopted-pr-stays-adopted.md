### Fixed

- A pull request you or Radar adopted (`radar pr adopt`) stays one Radar works on when it also asks for your review. Radar used to file a review of it anyway, which `radar pr review` then refused to post. A review ticket already filed for such a pull request is let go (a queued one goes back to the backlog), and `radar pr review` on it now says how to have it reviewed instead: `radar pr drop <pr>`.
