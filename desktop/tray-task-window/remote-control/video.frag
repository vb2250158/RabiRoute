#version 440
layout(location = 0) in vec2 uv;
layout(location = 0) out vec4 result;
layout(binding = 0) uniform sampler2D luma;
layout(binding = 1) uniform sampler2D blue;
layout(binding = 2) uniform sampler2D red;
layout(std140, binding = 3) uniform Matrix {
    vec4 rowR;
    vec4 rowG;
    vec4 rowB;
};
void main() {
    vec4 video = vec4(texture(luma, uv).r, texture(blue, uv).r, texture(red, uv).r, 1.0);
    result = vec4(dot(video, rowR), dot(video, rowG), dot(video, rowB), 1.0);
}
