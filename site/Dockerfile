FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY index.html bg.jpg icon.png wall.jpg demo.json /usr/share/nginx/html/
COPY app /usr/share/nginx/html/app
EXPOSE 8080
