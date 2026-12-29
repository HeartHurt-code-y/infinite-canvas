from setuptools import find_namespace_packages, setup

setup(
    name="cli-anything-infinite-canvas",
    version="2.7.1",
    description="通过本机无限画布桌面服务操作画布和素材",
    python_requires=">=3.10",
    packages=find_namespace_packages(include=["cli_anything.*"], exclude=["*.tests", "*.skills"]),
    package_data={"cli_anything.infinite_canvas": ["skills/SKILL.md", "README.md"]},
    license_files=["LICENSE-CLI-Anything", "NOTICE"],
    install_requires=["click>=8.1,<9"],
    entry_points={"console_scripts": [
        "cli-anything-infinite-canvas=cli_anything.infinite_canvas.infinite_canvas_cli:main",
    ]},
)
