### Fixed

- A round handed back with no new commit no longer leaves its ticket in review with no PR. When the head already passed review (the repo's pre-push hook refused the push, and the worker found nothing to change), it goes straight to the push again, with no second review. When the worker answered every blocking finding (refuted, filed or a duplicate) without changing the code, the verifier reads each finding again beside the worker's answer: if none still holds, the change passes; if one does, another round would change nothing, so it steps back instead.
