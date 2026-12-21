### Added

- Reviewers report a fourth kind of finding, `tests`: a test that wouldn't catch what it's there for (it still passes with the code it checks deliberately broken, or doesn't test what it says). It blocks by default, as such findings did when they were reported as correctness. To make them advisory in a development workflow, take `tests` out of the review node's `blocks` param.
